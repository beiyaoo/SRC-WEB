#!/usr/bin/env python3
"""Build a reproducible code-only update ZIP; never reads the business data tree."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import re
import shutil
import sys
import tempfile
import zipfile

from release_lib import FORMAT, Inspector, ReleaseError, collect, json_bytes, load_policy, sha


def build(root: Path, output: Path, version: str, *, integrations: bool = True, epoch: int = 315532800, policy_file: Path | None = None):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', version):
        raise ReleaseError('Invalid release version')
    root = root.resolve(strict=True)
    policy = load_policy(policy_file)
    if output.suffix.lower() != '.zip' or output.is_symlink():
        raise ReleaseError('Output must be a new ZIP path')
    output = output.absolute()
    if any((root / prefix).resolve() == output or (root / prefix).resolve() in output.parents for prefix in policy['roots'] + policy['optionalIntegrationRoots']):
        raise ReleaseError('Output cannot be inside a selected source directory')
    sidecar = output.with_suffix(output.suffix + '.sha256')
    manifest_path = output.with_suffix(output.suffix + '.manifest.json')
    if any(path.exists() or path.is_symlink() for path in (output, sidecar, manifest_path)):
        raise ReleaseError('Refusing to overwrite an existing release artifact')
    date = datetime.fromtimestamp(epoch, timezone.utc)
    if not 1980 <= date.year <= 2107:
        raise ReleaseError('ZIP timestamp must be between 1980 and 2107')
    stamp = (date.year, date.month, date.day, date.hour, date.minute, date.second // 2 * 2)
    selected = collect(root, policy, integrations)
    inspector = Inspector()
    files = []
    for source in selected:
        name = source.relative_to(root).as_posix()
        raw = source.read_bytes()
        inspector.inspect(name, raw)
        files.append({'path': name, 'size': len(raw), 'sha256': sha(raw), 'mode': '0755' if source.suffix in ('.sh', '.py') or source.name == 'gradlew' else '0644'})
    manifest = {'format': FORMAT, 'version': version, 'kind': 'code-only', 'dataIncluded': False, 'requiresExistingData': True,
                'packageRoot': policy['packageRoot'], 'optionalIntegrationsIncluded': integrations, 'sourceDateEpoch': epoch,
                'sourcePolicySha256': sha(json_bytes(policy)), 'files': files}
    output.parent.mkdir(parents=True, exist_ok=True)
    created = []
    try:
        with tempfile.TemporaryDirectory(prefix='.code-release-', dir=output.parent) as temporary:
            staging_directory = Path(temporary).resolve()
            if staging_directory.parent != output.parent.resolve() or not staging_directory.name.startswith('.code-release-'):
                raise ReleaseError('Unsafe temporary staging path')
            staged = staging_directory / 'code.zip'
            with zipfile.ZipFile(staged, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
                for record in files + [{'path': 'RELEASE.json', 'mode': '0644'}]:
                    raw = json_bytes(manifest) if record['path'] == 'RELEASE.json' else (root / record['path']).read_bytes()
                    if record['path'] != 'RELEASE.json' and (len(raw) != record['size'] or sha(raw) != record['sha256']):
                        raise ReleaseError('Source changed during build: ' + record['path'])
                    entry = zipfile.ZipInfo(policy['packageRoot'] + '/' + record['path'], stamp)
                    entry.create_system = 3
                    entry.external_attr = (0o100000 | int(record['mode'], 8)) << 16
                    entry.compress_type = zipfile.ZIP_DEFLATED
                    archive.writestr(entry, raw, compresslevel=9)
            digest = sha(staged.read_bytes())
            manifest_sidecar = {**manifest, 'archive': output.name, 'archiveSize': staged.stat().st_size, 'archiveSha256': digest, 'verification': inspector.report()}
            for destination, data in ((output, None), (sidecar, (digest + '  ' + output.name + '\n').encode('utf-8')), (manifest_path, json_bytes(manifest_sidecar))):
                with destination.open('xb') as stream:
                    created.append(destination)
                    if data is None:
                        with staged.open('rb') as source:
                            shutil.copyfileobj(source, stream, 1024 * 1024)
                    else:
                        stream.write(data)
        return {'archive': str(output), 'sha256': digest, 'files': len(files), 'dataIncluded': False, 'verification': inspector.report()}
    except BaseException:
        for destination in reversed(created):
            destination.unlink(missing_ok=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--version', required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--without-integrations', action='store_true', help='Omit optional integration source and plugin packages')
    parser.add_argument('--epoch', type=int, default=315532800, help='Reproducible ZIP timestamp; default 1980-01-01 UTC')
    args = parser.parse_args()
    try:
        print(json_bytes(build(args.project, args.out, args.version, integrations=not args.without_integrations, epoch=args.epoch)).decode('utf-8'), end='')
    except (ReleaseError, OSError, ValueError, zipfile.BadZipFile) as error:
        print('Build failed: ' + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
