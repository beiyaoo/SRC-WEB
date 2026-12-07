#!/usr/bin/env python3
"""Build the fixed-file, offline roster assistant updater from a verified release baseline."""
import argparse
import ast
import base64
import json
from pathlib import Path
import posixpath
import re
import tempfile
import zipfile
import zlib

from release_lib import Inspector, ReleaseError, json_bytes, safe_name, sha, strict_json
from verify import verify

PATCH = 'roster-bot-20261207-r7'
VERSION = '3.18.23'
BASELINE_VERSION = re.compile(r'3\.18\.(18|19|20|21|22)')
SHA256 = re.compile(r'[a-f0-9]{64}')
PACKAGE_PREFIX = 'SRC-Web-IP/'
FILES = tuple(sorted((
    'tools/sync-shared.mjs',
    'shared/manifest.json', 'shared/server/live-attention.cjs',
    'shared/public/vendor/magic-ui/effects.js', 'shared/public/vendor/magic-ui/LICENSES.txt',
    'docs/分队建议Bot.md',
    'live/server/server.js', 'live/server/roster-history.js',
    'live/server/manual-result.js', 'live/server/mc-sync.js', 'live/server/roster-publication.js',
    'live/server/round-breakdown.js', 'live/public/bilibili.js', 'live/public/score-privacy.js',
    'registration/server.mjs', 'registration/lib/roster-history.mjs',
    'registration/lib/teammate-preferences.mjs', 'registration/lib/roster-insights.mjs',
    'registration/lib/roster-self-ratings.mjs',
    'registration/lib/submission-withdrawals.mjs',
    'registration/lib/roster-carryover.mjs', 'registration/public/admin-carryover.js',
    'registration/lib/live-attention.cjs', 'registration/lib/qq-api.mjs',
    'registration/lib/qq-bindings.mjs', 'registration/lib/qq-bot.mjs',
    'registration/lib/qq-poster.mjs', 'registration/lib/qq-registration-reminders.mjs',
    'registration/lib/qq-registration-source.mjs', 'registration/lib/qq-template-images.mjs',
    'registration/public/admin.html', 'registration/public/admin-offers.js',
    'registration/public/registration.js', 'registration/public/portal.js',
    'registration/public/withdraw-submission.js',
    'registration/public/roster-board.js', 'registration/public/roster-drag-scroll.js',
    'registration/public/roster-insights.js', 'registration/public/roster-insights.css',
    'registration/public/roster-balance.js', 'registration/public/roster-bot-commands.js',
    'registration/public/roster-bot-window.js', 'registration/public/roster-bot-layout.js',
    'registration/public/styles.css', 'registration/public/forest.css', 'registration/public/portal.css',
)))
IMPORT = re.compile(r'''(?:\bfrom\s*|\bimport\s*\(|\brequire\s*\()\s*['"](\.[^'"]+)['"]''')
PRIOR_UPDATERS = (
    'update-roster-obs-20261119.py', 'update-live-final-20261126.py',
    'update-live-final-20261126-r2-only.py', 'update-live-recap-20261122.py',
    'update-live-recap-20261122-r2.py', 'update-roster-bot-20261206.py',
    'update-roster-bot-20261206-r4.py', 'update-roster-bot-20261206-r5.py',
    'update-roster-bot-20261207-r6.py',
)


def baseline(spec, files, owners, policy_dir=None):
    version, separator, filename = spec.partition('=')
    if not separator or not BASELINE_VERSION.fullmatch(version):
        raise ReleaseError('This cumulative feature updater requires a verified 3.18.18, 3.18.19, 3.18.20, 3.18.21 or 3.18.22 baseline')
    file = Path(filename).absolute()
    digest = file.with_suffix(file.suffix + '.sha256').read_text(encoding='utf-8').split()[0]
    with zipfile.ZipFile(file) as archive:
        if policy_dir is not None:
            with tempfile.TemporaryDirectory(prefix='.src-baseline-policy-', dir=policy_dir) as temporary:
                policy = Path(temporary) / 'manifest.json'
                policy.write_bytes(archive.read(PACKAGE_PREFIX + 'tools/release/manifest.json'))
                if verify(file, policy_file=policy)['sha256'] != digest:
                    raise ReleaseError('Baseline archive changed during verification')
        elif not SHA256.fullmatch(digest) or sha(file.read_bytes()) != digest:
            raise ReleaseError('Baseline archive checksum mismatch')
        manifest = strict_json(archive.read(PACKAGE_PREFIX + 'RELEASE.json'))
        if manifest.get('version') != version:
            raise ReleaseError('Baseline archive version mismatch')
        names = {name.removeprefix(PACKAGE_PREFIX) for name in archive.namelist() if name.startswith(PACKAGE_PREFIX)}
        imports, dependencies, _ = import_closure(
            files, names, lambda name: source_imports(archive.read(PACKAGE_PREFIX + name)))
        dependencies.update(owners - files.keys())
        if not dependencies <= names:
            raise ReleaseError('Missing shared synchronization owner in baseline: ' + version)
        hashes = {name: sha(archive.read(PACKAGE_PREFIX + name)) if name in names else None for name in files}
    return {'version': version, 'archiveSha256': digest, 'hashes': hashes,
            'dependencies': sorted(dependencies), 'imports': imports}


def prior_hashes(root):
    result = {name: [] for name in FILES}
    for filename in PRIOR_UPDATERS:
        file = root / 'releases' / filename
        if not file.exists():
            continue
        values = {}
        tree = ast.parse(file.read_text(encoding='utf-8-sig'))
        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                key = node.targets[0].id
                if key in ('PATCH', 'PATCHES', 'PAYLOAD_BASE64', 'PAYLOAD_SHA256', 'COMPRESSED_SHA256'):
                    values[key] = ast.literal_eval(node.value)
        if 'PAYLOAD_BASE64' in values:
            packed = base64.b64decode(values['PAYLOAD_BASE64'], validate=True)
            if len(packed) > 32 * 1024 * 1024 or sha(packed) != values['COMPRESSED_SHA256']:
                raise ReleaseError('Prior updater compressed checksum mismatch: ' + filename)
            inflater = zlib.decompressobj()
            raw = inflater.decompress(packed, 32 * 1024 * 1024 + 1)
            if len(raw) > 32 * 1024 * 1024 or not inflater.eof or inflater.unused_data or inflater.unconsumed_tail or sha(raw) != values['PAYLOAD_SHA256']:
                raise ReleaseError('Prior updater payload checksum mismatch: ' + filename)
            records = json.loads(raw)['files']
        else:
            patches = values.get('PATCHES', {})
            raw = json.dumps({'patch': values.get('PATCH'), 'files': patches}, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
            if sha(raw) != values.get('PAYLOAD_SHA256'):
                raise ReleaseError('Prior readable patch checksum mismatch: ' + filename)
            records = [{'path': name, **record} for name, record in patches.items()]
        for record in records:
            name = record['path']
            if name not in result:
                continue
            for value in [record['sha256'], *record.get('baselineSha256s', [])]:
                if value is not None and not re.fullmatch(r'[a-f0-9]{64}', value):
                    raise ReleaseError('Prior updater has an invalid baseline checksum')
                if value not in result[name]:
                    result[name].append(value)
    return result


def source_imports(data):
    return IMPORT.findall(data.decode('utf-8-sig'))


def import_closure(files, names, read_imports):
    pending, visited = list(files), set()
    imports, dependencies = {}, set()
    while pending:
        name = pending.pop()
        if name in visited or Path(name).suffix not in ('.js', '.mjs', '.cjs'):
            continue
        visited.add(name)
        references = source_imports(files[name]) if name in files else read_imports(name)
        if name not in files:
            imports[name] = references
        for relative in references:
            target = safe_name(posixpath.normpath(posixpath.join(posixpath.dirname(name), relative)))
            if target not in files:
                if target not in names:
                    raise ReleaseError('Missing dependency in target baseline: ' + name + ' -> ' + target)
                dependencies.add(target)
            if target not in visited:
                pending.append(target)
    return imports, dependencies, len(visited)


def source_files(root, inspector):
    files = {}
    for name in FILES:
        safe_name(name)
        file = root / name
        if file.is_symlink() or file.resolve() != file or file.stat().st_nlink != 1:
            raise ReleaseError('Unsafe source file: ' + name)
        data = file.read_bytes()
        inspector.inspect(name, data)
        files[name] = data
    if re.search(rb'(?:src-design|site-design|live-design|registration-design)\.css', files['registration/public/admin.html']):
        raise ReleaseError('The retired visual overlay must not be restored')
    shared = strict_json(files['shared/manifest.json'])
    rows = shared.get('files', [])
    if shared.get('version') != 1 or len(rows) != 21 or sum(len(row['targets']) for row in rows) != 59:
        raise ReleaseError('Unexpected shared synchronization groups')
    owners = {safe_name(row['source']) for row in rows}
    if any(name.endswith('/src-design.css') for name in owners):
        raise ReleaseError('Retired shared design synchronization group')
    return files, owners


def catalog_baselines(file):
    catalog = strict_json(file.read_bytes())
    if (catalog.get('format') != 1 or catalog.get('version') != VERSION or catalog.get('patch') != PATCH
            or set(catalog['priorHashes']) != set(FILES) or not catalog['baselines']):
        raise ReleaseError('Invalid or outdated updater baseline catalog')
    for row in catalog['baselines']:
        if (not BASELINE_VERSION.fullmatch(row['version']) or not SHA256.fullmatch(row['archiveSha256'])
                or set(row['hashes']) != set(FILES)):
            raise ReleaseError('Invalid updater baseline catalog record')
        for name in row['dependencies']:
            safe_name(name)
        for name, references in row['imports'].items():
            if name not in row['dependencies'] or not isinstance(references, list) or not all(
                    isinstance(reference, str) and reference.startswith('.') for reference in references):
                raise ReleaseError('Invalid updater baseline import record')
        for value in row['hashes'].values():
            if value is not None and not SHA256.fullmatch(value):
                raise ReleaseError('Invalid updater baseline file checksum')
    for hashes in catalog['priorHashes'].values():
        if not isinstance(hashes, list) or any(value is not None and not SHA256.fullmatch(value) for value in hashes):
            raise ReleaseError('Invalid updater catalog prior checksum')
    return catalog['baselines'], catalog['priorHashes']


def write_catalog(root, output, specs):
    files, owners = source_files(root, Inspector())
    archives = [baseline(spec, files, owners, policy_dir=output.parent) for spec in specs]
    versions = [row['version'] for row in archives]
    if len(set(versions)) != len(versions):
        raise ReleaseError('Duplicate baseline version')
    data = json_bytes({'format': 1, 'version': VERSION, 'patch': PATCH,
                       'baselines': archives, 'priorHashes': prior_hashes(root)})
    Inspector().inspect(output.name, data)
    with output.open('xb') as handle:
        handle.write(data)
    return {'catalog': str(output), 'baselineVersions': versions, 'sha256': sha(data)}


def build(root, output, specs=None, *, catalog=None):
    root = root.resolve(strict=True)
    outputs = (output, output.with_suffix(output.suffix + '.sha256'), output.with_suffix(output.suffix + '.manifest.json'))
    if output.suffix != '.py' or any(file.exists() or file.is_symlink() for file in outputs):
        raise ReleaseError('Output must be a new Python updater; existing deliveries are immutable')
    inspector = Inspector()
    files, owners = source_files(root, inspector)
    closures = {}
    if catalog is not None:
        if strict_json((root / 'package.json').read_bytes()).get('version') != VERSION:
            raise ReleaseError('The current release version has no approved updater profile')
        baselines, prior = catalog_baselines(catalog)
    else:
        baselines = [baseline(spec, files, owners) for spec in specs]
        prior = prior_hashes(root)
    versions = tuple(row['version'] for row in baselines)
    if len(set(versions)) != len(versions):
        raise ReleaseError('Duplicate baseline version')
    for row in baselines:
        names = set(row['dependencies'])
        _, _, closure_size = import_closure(files, names, row['imports'].__getitem__)
        if not (owners - files.keys()) <= names:
            raise ReleaseError('Missing shared synchronization owner in baseline: ' + row['version'])
        closures[row['version']] = closure_size
    records = []
    for name, data in files.items():
        hashes = list(dict.fromkeys([*(row['hashes'][name] for row in baselines), *prior[name]]))
        records.append({'path': name, 'sha256': sha(data), 'size': len(data),
                        'content': base64.b64encode(data).decode('ascii'), 'baselineSha256s': hashes})
    raw = json.dumps({'format': 1, 'patch': PATCH, 'baselineVersions': list(versions), 'files': records},
                     ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
    packed = zlib.compress(raw, 9)
    source = Path(__file__).with_name('templates').joinpath('roster-updater.py.txt').read_text(encoding='utf-8')
    constants = {'PATCH': PATCH, 'BASELINE_VERSIONS': versions, 'PAYLOAD_SHA256': sha(raw),
                 'COMPRESSED_SHA256': sha(packed), 'PAYLOAD_BASE64': base64.b64encode(packed).decode('ascii'), 'ALLOWED': FILES}
    for key, value in constants.items():
        source = source.replace('@@' + key + '@@', repr(value))
    if '@@' in source:
        raise ReleaseError('Unresolved updater template constant')
    data = source.encode('utf-8')
    compile(source, output.name, 'exec')
    inspector.inspect(output.name, data)
    for record in records:
        if (root / record['path']).read_bytes() != files[record['path']]:
            raise ReleaseError('Source changed during updater build: ' + record['path'])
    manifest = {'format': 'src-offline-updater-v1', 'version': VERSION, 'patch': PATCH,
                'archive': output.name, 'archiveSize': len(data), 'archiveSha256': sha(data),
                'payloadSha256': sha(raw), 'compressedSha256': sha(packed),
                'baselineVersions': list(versions), 'baselineArchives': {row['version']: row['archiveSha256'] for row in baselines},
                'dependencyClosure': closures, 'dataIncluded': False,
                'sharedSynchronization': {'groups': 21, 'targets': 59, 'retiredDesignGroupRemoved': True},
                'files': [{key: value for key, value in row.items() if key != 'content'} for row in records],
                'verification': inspector.report()}
    output.parent.mkdir(parents=True, exist_ok=True)
    created = []
    try:
        for file, value in zip(outputs, (data, (sha(data) + '  ' + output.name + '\n').encode('utf-8'), json_bytes(manifest))):
            with file.open('xb') as handle:
                created.append(file)
                handle.write(value)
    except BaseException:
        for file in reversed(created):
            file.unlink(missing_ok=True)
        raise
    return {'updater': str(output), 'sha256': sha(data), 'files': len(records), 'bytes': len(data),
            'baselineVersions': list(versions), 'dependencyClosure': closures, 'verification': inspector.report()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--out', type=Path, required=True)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument('--baseline', action='append', metavar='VERSION=VERIFIED_ZIP')
    inputs.add_argument('--baseline-catalog', type=Path, metavar='VERIFIED_CATALOG_JSON')
    parser.add_argument('--write-catalog', action='store_true', help='Write a catalog from fully verified baseline ZIPs instead of an updater')
    args = parser.parse_args()
    if args.write_catalog and (not args.baseline or args.out.suffix != '.json'):
        parser.error('--write-catalog requires --baseline and a new JSON output path')
    try:
        if args.write_catalog:
            report = write_catalog(args.root.resolve(strict=True), args.out.absolute(), args.baseline)
        else:
            report = build(args.root, args.out.absolute(), args.baseline, catalog=args.baseline_catalog)
        print(json.dumps(report, ensure_ascii=False))
    except (OSError, ValueError, KeyError, TypeError, ReleaseError, zipfile.BadZipFile) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
