#!/usr/bin/env python3
"""Build or verify a complete program ZIP that requires the existing business data."""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tempfile
import zipfile

from release_lib import Inspector, MAX_ENTRY, ReleaseError, allowed_source, collect, json_bytes, load_policy, safe_name, sha, strict_json

FORMAT = 'src-full-no-data-release-v1'
RUNTIME_NAMES = (
    'node.exe', 'esbuild.exe', 'caddy.exe', 'gitea.exe', 'LICENSE',
    'THIRD-PARTY-NOTICES.txt', 'THIRD-PARTY-MANIFEST.json', '来源说明.txt',
    'esbuild-LICENSE.txt', 'esbuild-NOTICE.txt', 'esbuild-THIRD-PARTY-NOTICES.txt',
    'Caddy-LICENSE.txt', 'Caddy-THIRD-PARTY-NOTICES.txt',
    'Gitea-LICENSE.txt', 'Gitea-NOTICE.txt', 'Gitea-THIRD-PARTY-NOTICES.txt',
)
EXTRA_FILES = tuple('runtime/' + name for name in RUNTIME_NAMES) + (
    'launcher/collect-runtime-licenses.mjs', '远程主机-放行端口.bat',
)
DEPENDENCY_ROOT = 'registration/node_modules/nodemailer'
REQUIRED_DEPENDENCY = (
    'package.json', 'LICENSE', 'dist/esm/nodemailer.js', 'dist/cjs/nodemailer.js',
)
REQUIRED_PROFILE_FILES = ('tools/release/full.py', 'tools/release/FULL-NO-DATA.md', 'tools/release/full-dependencies.json')
DENIED_PARTS = {'.runtime', '.updates', '.git', '__pycache__', 'node_modules', 'data', 'config', 'test', 'tests', 'logs', 'artifacts'}
DENIED_SUFFIXES = {'.sqlite', '.db', '.db3', '.key', '.pem', '.p12', '.pfx', '.crt', '.log', '.bak', '.pyc'}


def file_sha(file: Path):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def dependency_path(name: str) -> bool:
    safe_name(name)
    if not name.startswith(DEPENDENCY_ROOT + '/'):
        return False
    parts = PurePosixPath(name[len(DEPENDENCY_ROOT) + 1:]).parts
    return not any(part.casefold() in DENIED_PARTS or part.startswith('.') for part in parts) and PurePosixPath(name).suffix.casefold() not in DENIED_SUFFIXES


def load_dependencies(file: Path | None = None):
    value = strict_json((file or Path(__file__).with_name('full-dependencies.json')).read_bytes())
    if value.get('format') != 1 or value.get('package') != 'nodemailer' or not isinstance(value.get('version'), str) or not isinstance(value.get('integrity'), str):
        raise ReleaseError('Unsupported production dependency profile')
    paths = set()
    for record in value['files']:
        name = safe_name(record['path'])
        if name.casefold() in paths or not dependency_path(DEPENDENCY_ROOT + '/' + name) or not re.fullmatch('[a-f0-9]{64}', record['sha256']) or not isinstance(record['size'], int) or record['size'] < 0:
            raise ReleaseError('Invalid production dependency record')
        paths.add(name.casefold())
    if not {name.casefold() for name in REQUIRED_DEPENDENCY}.issubset(paths):
        raise ReleaseError('Incomplete production dependency profile')
    return value


def allowed_full(name, policy, dependencies):
    approved = {DEPENDENCY_ROOT + '/' + record['path'] for record in dependencies['files']}
    return name in EXTRA_FILES or name in approved or allowed_source(name, policy)


def source_file(root: Path, name: str):
    safe_name(name)
    current = root
    for part in PurePosixPath(name).parts:
        current = current / part
        if current.is_symlink() or getattr(current, 'is_junction', lambda: False)():
            raise ReleaseError('Linked program source: ' + name)
    if not current.is_file() or current.resolve() != root / name or current.stat().st_nlink != 1:
        raise ReleaseError('Missing or unsafe program source: ' + name)
    if current.stat().st_size > MAX_ENTRY:
        raise ReleaseError('Program source exceeds size limit: ' + name)
    return current


def check_runtime(read, dependencies):
    metadata = strict_json(read('runtime/THIRD-PARTY-MANIFEST.json'))
    for name in ('node', 'esbuild', 'caddy'):
        if sha(read('runtime/' + name + '.exe')) != metadata[name]['binarySha256']:
            raise ReleaseError('Runtime binary checksum mismatch: ' + name)
    gitea = strict_json(read('forge/release.json'))
    if sha(read('runtime/gitea.exe')) != gitea['binaries']['win32-x64']['sha256']:
        raise ReleaseError('Runtime binary checksum mismatch: gitea')
    package = strict_json(read(DEPENDENCY_ROOT + '/package.json'))
    lock = strict_json(read('registration/package-lock.json'))
    declared = strict_json(read('registration/package.json'))
    locked = lock['packages']['node_modules/nodemailer']
    if package.get('name') != 'nodemailer' or package.get('version') != declared.get('dependencies', {}).get('nodemailer') or package['version'] != locked['version'] or package['version'] != dependencies['version'] or locked.get('integrity') != dependencies['integrity']:
        raise ReleaseError('Mail dependency does not match the declared version')
    if package.get('dependencies'):
        raise ReleaseError('Mail dependency has additional dependencies; update the full profile first')
    for record in dependencies['files']:
        raw = read(DEPENDENCY_ROOT + '/' + record['path'])
        if len(raw) != record['size'] or sha(raw) != record['sha256']:
            raise ReleaseError('Production dependency file checksum mismatch: ' + record['path'])
    if read('tools/release/full-dependencies.json') != json_bytes(dependencies):
        raise ReleaseError('Packaged dependency profile does not match the approved profile')


def build(root: Path, output: Path, version: str, *, policy_file: Path | None = None, dependency_file: Path | None = None):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', version):
        raise ReleaseError('Invalid release version')
    root = root.resolve(strict=True)
    policy = load_policy(policy_file)
    dependencies = load_dependencies(dependency_file)
    approved_dependency = {DEPENDENCY_ROOT + '/' + record['path'] for record in dependencies['files']}
    output = output.absolute()
    if output.suffix.lower() != '.zip' or output.is_symlink():
        raise ReleaseError('Output must be a new ZIP path')
    selected = {file.relative_to(root).as_posix(): file for file in collect(root, policy)}
    for name in EXTRA_FILES:
        selected[name] = source_file(root, name)
    pending = [root / DEPENDENCY_ROOT]
    while pending:
        directory = pending.pop()
        if directory.is_symlink() or getattr(directory, 'is_junction', lambda: False)():
            raise ReleaseError('Linked dependency directory')
        for item in sorted(directory.iterdir()):
            name = item.relative_to(root).as_posix()
            if item.is_symlink() or getattr(item, 'is_junction', lambda: False)():
                raise ReleaseError('Linked dependency entry: ' + name)
            if item.is_dir():
                if not dependency_path(name + '/entry'):
                    raise ReleaseError('Unexpected dependency directory: ' + name)
                pending.append(item)
            elif name in approved_dependency:
                selected[name] = source_file(root, name)
            else:
                raise ReleaseError('Unexpected dependency file: ' + name)
    required = set(policy['requiredFiles']) | set(EXTRA_FILES) | set(REQUIRED_PROFILE_FILES) | approved_dependency
    if not required.issubset(selected):
        raise ReleaseError('Full program files are missing: ' + ', '.join(sorted(required - selected.keys())))
    if len({name.casefold() for name in selected}) != len(selected):
        raise ReleaseError('Case-colliding program paths')
    source_roots = policy['roots'] + policy['optionalIntegrationRoots'] + ['runtime', DEPENDENCY_ROOT]
    if any((root / name).resolve() == output or (root / name).resolve() in output.parents for name in source_roots):
        raise ReleaseError('Output cannot be inside a selected source directory')
    check_runtime(lambda name: selected[name].read_bytes(), dependencies)
    sidecar = output.with_suffix('.zip.sha256')
    outside = output.with_suffix('.zip.manifest.json')
    if any(file.exists() or file.is_symlink() for file in (output, sidecar, outside)):
        raise ReleaseError('Refusing to overwrite an existing release artifact')
    inspector = Inspector()
    records = []
    for name in sorted(selected):
        raw = selected[name].read_bytes()
        inspector.inspect(name, raw)
        mode = '0755' if PurePosixPath(name).suffix in ('.sh', '.py', '.exe') or PurePosixPath(name).name == 'gradlew' else '0644'
        records.append({'path': name, 'size': len(raw), 'sha256': sha(raw), 'mode': mode})
    release = {
        'format': FORMAT, 'version': version, 'kind': 'full-no-data', 'packageRoot': policy['packageRoot'],
        'dataIncluded': False, 'requiresExistingData': True, 'windowsRuntimeIncluded': True,
        'optionalIntegrationsIncluded': True, 'sourcePolicySha256': sha(json_bytes(policy)),
        'dependencyProfileSha256': sha(json_bytes(dependencies)), 'files': records,
    }
    release_bytes = json_bytes(release)
    inspector.inspect('RELEASE.json', release_bytes)
    output.parent.mkdir(parents=True, exist_ok=True)
    created = []
    try:
        with tempfile.TemporaryDirectory(prefix='.full-release-', dir=output.parent) as temporary:
            staging = Path(temporary).resolve()
            if staging.parent != output.parent.resolve() or not staging.name.startswith('.full-release-'):
                raise ReleaseError('Unsafe temporary staging path')
            staged = staging / 'full.zip'
            with zipfile.ZipFile(staged, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
                for record in records + [{'path': 'RELEASE.json', 'mode': '0644'}]:
                    raw = release_bytes if record['path'] == 'RELEASE.json' else selected[record['path']].read_bytes()
                    if record['path'] != 'RELEASE.json' and (len(raw) != record['size'] or sha(raw) != record['sha256']):
                        raise ReleaseError('Program source changed during build: ' + record['path'])
                    entry = zipfile.ZipInfo(policy['packageRoot'] + '/' + record['path'], (1980, 1, 1, 0, 0, 0))
                    entry.create_system = 3
                    entry.external_attr = (stat.S_IFREG | int(record['mode'], 8)) << 16
                    archive.writestr(entry, raw, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
            digest = file_sha(staged)
            external = {**release, 'archive': output.name, 'archiveSize': staged.stat().st_size, 'archiveSha256': digest, 'verification': inspector.report()}
            for target, data in ((output, None), (sidecar, (digest + '  ' + output.name + '\n').encode()), (outside, json_bytes(external))):
                with target.open('xb') as stream:
                    created.append(target)
                    if data is None:
                        with staged.open('rb') as source:
                            shutil.copyfileobj(source, stream, 1024 * 1024)
                    else:
                        stream.write(data)
        return {'archive': str(output), 'sha256': digest, 'files': len(records), 'dataIncluded': False, **inspector.report()}
    except BaseException:
        for file in reversed(created):
            file.unlink(missing_ok=True)
        raise


def verify(output: Path, *, policy_file: Path | None = None, dependency_file: Path | None = None):
    policy = load_policy(policy_file)
    dependencies = load_dependencies(dependency_file)
    if output.is_symlink() or not output.is_file():
        raise ReleaseError('A regular full program ZIP is required')
    sidecar, manifest = output.with_suffix('.zip.sha256'), output.with_suffix('.zip.manifest.json')
    if any(file.is_symlink() or not file.is_file() for file in (sidecar, manifest)):
        raise ReleaseError('Regular checksum and manifest sidecars are required')
    digest = file_sha(output)
    if sidecar.read_text(encoding='utf-8-sig').strip() != digest + '  ' + output.name:
        raise ReleaseError('Archive checksum sidecar mismatch')
    outside = strict_json(manifest.read_bytes())
    if outside.get('archive') != output.name or outside.get('archiveSize') != output.stat().st_size or outside.get('archiveSha256') != digest:
        raise ReleaseError('Archive manifest sidecar mismatch')
    inspector = Inspector()
    with zipfile.ZipFile(output) as archive:
        entries = archive.infolist()
        names = [safe_name(item.filename) for item in entries]
        prefix = policy['packageRoot'] + '/'
        if len({name.casefold() for name in names}) != len(names) or any(item.is_dir() or not item.filename.startswith(prefix) for item in entries):
            raise ReleaseError('Unexpected or duplicate full program archive entry')
        release = strict_json(archive.read(prefix + 'RELEASE.json'))
        if release.get('format') != FORMAT or release.get('kind') != 'full-no-data' or release.get('dataIncluded') is not False or release.get('requiresExistingData') is not True or release.get('windowsRuntimeIncluded') is not True or release.get('optionalIntegrationsIncluded') is not True or release.get('packageRoot') != policy['packageRoot'] or release.get('sourcePolicySha256') != sha(json_bytes(policy)) or release.get('dependencyProfileSha256') != sha(json_bytes(dependencies)):
            raise ReleaseError('Not a supported full program release')
        expected = {}
        for record in release['files']:
            name = safe_name(record['path'])
            if name.casefold() in {value.casefold() for value in expected} or not allowed_full(name, policy, dependencies):
                raise ReleaseError('Unapproved full program path: ' + name)
            expected[name] = record
        required = set(policy['requiredFiles']) | set(EXTRA_FILES) | set(REQUIRED_PROFILE_FILES) | {DEPENDENCY_ROOT + '/' + record['path'] for record in dependencies['files']}
        if not required.issubset(expected) or set(names) != {prefix + name for name in expected} | {prefix + 'RELEASE.json'}:
            raise ReleaseError('Full program file list is incomplete or does not match the manifest')
        for entry in entries:
            if entry.flag_bits & 1 or not stat.S_ISREG(entry.external_attr >> 16) or entry.file_size > MAX_ENTRY:
                raise ReleaseError('Unsupported full program archive member')
            if any(ord(char) > 127 for char in entry.filename) and not entry.flag_bits & 0x800:
                raise ReleaseError('Non-ASCII outer filename must declare UTF-8')
            name = entry.filename[len(prefix):]
            raw = archive.read(entry)
            inspector.inspect(name, raw)
            if name in expected:
                record = expected[name]
                if len(raw) != record['size'] or sha(raw) != record['sha256'] or stat.S_IMODE(entry.external_attr >> 16) != int(record['mode'], 8):
                    raise ReleaseError('Full program checksum, size or mode mismatch: ' + name)
        check_runtime(lambda name: archive.read(prefix + name), dependencies)
        if any(outside.get(key) != value for key, value in release.items()) or outside.get('verification') != inspector.report():
            raise ReleaseError('Inner/outer full program manifest mismatch')
    return {'ok': True, 'archive': str(output), 'version': release['version'], 'sha256': digest, 'files': len(expected), 'dataIncluded': False, **inspector.report()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    creator = commands.add_parser('build')
    creator.add_argument('--project', type=Path, default=Path(__file__).resolve().parents[2])
    creator.add_argument('--version', required=True)
    creator.add_argument('--out', type=Path, required=True)
    validator = commands.add_parser('verify')
    validator.add_argument('archive', type=Path)
    args = parser.parse_args()
    try:
        result = build(args.project, args.out, args.version) if args.command == 'build' else verify(args.archive)
        print(json_bytes(result).decode(), end='')
    except (ReleaseError, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print('Full program release failed: ' + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
