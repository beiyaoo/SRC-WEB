#!/usr/bin/env python3
"""Read-only validation of a code-only ZIP and its checksum/manifest sidecars."""
import argparse
from pathlib import Path
import stat
import sys
import zipfile

from release_lib import FORMAT, Inspector, MAX_ENTRY, ReleaseError, allowed_source, json_bytes, load_policy, safe_name, sha, strict_json


def verify(archive_path: Path, *, policy_file: Path | None = None):
    policy = load_policy(policy_file)
    if archive_path.is_symlink() or not archive_path.is_file():
        raise ReleaseError('A regular release ZIP is required')
    sidecar_path = archive_path.with_suffix(archive_path.suffix + '.sha256')
    manifest_sidecar_path = archive_path.with_suffix(archive_path.suffix + '.manifest.json')
    if any(path.is_symlink() or not path.is_file() for path in (sidecar_path, manifest_sidecar_path)):
        raise ReleaseError('Regular checksum and manifest sidecars are required')
    sidecar = sidecar_path.read_text(encoding='utf-8-sig').strip()
    digest = sha(archive_path.read_bytes())
    if sidecar != digest + '  ' + archive_path.name:
        raise ReleaseError('Archive checksum sidecar mismatch')
    outside = strict_json(manifest_sidecar_path.read_bytes())
    if outside.get('archive') != archive_path.name or outside.get('archiveSha256') != digest or outside.get('archiveSize') != archive_path.stat().st_size:
        raise ReleaseError('Archive manifest sidecar mismatch')
    inspector = Inspector()
    with zipfile.ZipFile(archive_path) as archive:
        entries = archive.infolist()
        names = [safe_name(item.filename) for item in entries]
        if len({name.casefold() for name in names}) != len(names) or any(item.is_dir() for item in entries):
            raise ReleaseError('Duplicate or directory archive entries')
        prefix = policy['packageRoot'] + '/'
        if any(not name.startswith(prefix) for name in names):
            raise ReleaseError('Unexpected package root')
        release = strict_json(archive.read(prefix + 'RELEASE.json'))
        if release.get('format') != FORMAT or release.get('kind') != 'code-only' or release.get('dataIncluded') is not False or release.get('requiresExistingData') is not True or release.get('packageRoot') != policy['packageRoot']:
            raise ReleaseError('Not a supported code-only release')
        if release.get('sourcePolicySha256') != sha(json_bytes(policy)):
            raise ReleaseError('Release source policy does not match this verifier')
        expected = {}
        for item in release.get('files', []):
            name = safe_name(item['path'])
            if name in expected or not allowed_source(name, policy, release.get('optionalIntegrationsIncluded') is True):
                raise ReleaseError('Unapproved source path: ' + name)
            expected[name] = item
        if not expected or set(names) != {prefix + name for name in expected} | {prefix + 'RELEASE.json'}:
            raise ReleaseError('Package file list does not match manifest')
        for item in entries:
            if item.flag_bits & 1 or stat.S_ISLNK(item.external_attr >> 16) or item.file_size > MAX_ENTRY:
                raise ReleaseError('Unsupported outer archive member')
            if any(ord(char) > 127 for char in item.filename) and not item.flag_bits & 0x800:
                raise ReleaseError('Non-ASCII outer filename must declare UTF-8')
            relative = item.filename[len(prefix):]
            raw = archive.read(item)
            inspector.inspect(relative, raw)
            if relative in expected:
                record = expected[relative]
                if len(raw) != record['size'] or sha(raw) != record['sha256'] or stat.S_IMODE(item.external_attr >> 16) != int(record['mode'], 8):
                    raise ReleaseError('Source checksum, size or mode mismatch: ' + relative)
        for key, value in release.items():
            if outside.get(key) != value:
                raise ReleaseError('Inner/outer release manifest mismatch: ' + key)
    return {'ok': True, 'archive': str(archive_path), 'version': release['version'], 'sha256': digest, 'files': len(expected), 'dataIncluded': False, **inspector.report()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    try:
        print(json_bytes(verify(args.archive)).decode('utf-8'), end='')
    except (ReleaseError, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print('Verify failed: ' + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
