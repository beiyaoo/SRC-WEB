#!/usr/bin/env python3
"""Fetch the verified Windows x64 program dependencies for a clean checkout."""
from __future__ import annotations

import argparse
import base64
import hashlib
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
from urllib.request import Request, urlopen
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools' / 'release'))

from full import DEPENDENCY_ROOT, check_runtime, file_sha, load_dependencies, source_file
from release_lib import MAX_ENTRY, ReleaseError, sha, strict_json


def download(url: str, destination: Path):
    request = Request(url, headers={'User-Agent': 'SRC-Web-Release-Builder'})
    with urlopen(request, timeout=60) as response, destination.open('wb') as output:
        if not response.geturl().startswith('https://'):
            raise ReleaseError('Download must use HTTPS: ' + url)
        size = 0
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_ENTRY:
                raise ReleaseError('Download size limit exceeded: ' + url)
            output.write(chunk)


def zip_binary(archive_path: Path, member: str, target: Path):
    with zipfile.ZipFile(archive_path) as archive:
        entry = archive.getinfo(member)
        if entry.is_dir() or entry.file_size > MAX_ENTRY:
            raise ReleaseError('Invalid runtime archive member: ' + member)
        with archive.open(entry) as source, target.open('xb') as output:
            shutil.copyfileobj(source, output)


def stage_runtime(root: Path, staging: Path, name: str, url: str, expected: str,
                  member: str = '', archive_sha: str = ''):
    target = root / 'runtime' / name
    if target.exists() or target.is_symlink():
        if file_sha(source_file(root, 'runtime/' + name)) != expected:
            raise ReleaseError('Existing runtime checksum mismatch: ' + name)
        return

    print('Downloading ' + name, flush=True)
    binary = staging / name
    download_path = staging / (name + '.archive') if member else binary
    download(url, download_path)
    if archive_sha and file_sha(download_path) != archive_sha:
        raise ReleaseError('Runtime archive checksum mismatch: ' + name)
    if member and url.endswith('.zip'):
        zip_binary(download_path, member, binary)
    elif member:
        with tarfile.open(download_path, 'r:gz') as archive:
            entry = archive.getmember(member)
            if not entry.isfile() or entry.size > MAX_ENTRY:
                raise ReleaseError('Invalid runtime archive member: ' + member)
            with archive.extractfile(entry) as source, binary.open('xb') as output:
                shutil.copyfileobj(source, output)
    if file_sha(binary) != expected:
        raise ReleaseError('Runtime binary checksum mismatch: ' + name)


def stage_mail(staging: Path, dependencies):
    print('Downloading nodemailer', flush=True)
    version = dependencies['version']
    downloaded = staging / 'nodemailer.tgz'
    download(f'https://registry.npmjs.org/nodemailer/-/nodemailer-{version}.tgz', downloaded)
    digest = base64.b64encode(hashlib.sha512(downloaded.read_bytes()).digest()).decode('ascii')
    if 'sha512-' + digest != dependencies['integrity']:
        raise ReleaseError('Nodemailer archive integrity mismatch')
    staged = staging / 'nodemailer'
    with tarfile.open(downloaded, 'r:gz') as archive:
        for record in dependencies['files']:
            member = archive.getmember('package/' + record['path'])
            if not member.isfile() or member.size != record['size']:
                raise ReleaseError('Mail dependency file size mismatch: ' + record['path'])
            with archive.extractfile(member) as source:
                content = source.read()
            if sha(content) != record['sha256']:
                raise ReleaseError('Mail dependency file checksum mismatch: ' + record['path'])
            target = staged / record['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)


def prepare(root: Path):
    read = lambda name: source_file(root, name).read_bytes()
    runtime = strict_json(read('runtime/THIRD-PARTY-MANIFEST.json'))
    node, caddy, esbuild = (runtime[name] for name in ('node', 'caddy', 'esbuild'))
    gitea = strict_json(read('forge/release.json'))
    gitea_binary = gitea['binaries']['win32-x64']
    dependencies = load_dependencies(root / 'tools/release/full-dependencies.json')
    node_stem = f"node-v{node['version']}-win-x64"
    caddy_stem = f"caddy_{caddy['version']}_windows_amd64"
    mail = root / DEPENDENCY_ROOT
    with tempfile.TemporaryDirectory(prefix='.prepare-full-', dir=root) as temp_dir:
        staging = Path(temp_dir)
        stage_runtime(root, staging, 'node.exe',
                      f"https://nodejs.org/dist/v{node['version']}/{node_stem}.zip",
                      node['binarySha256'], node_stem + '/node.exe', node['archiveSha256'])
        stage_runtime(root, staging, 'caddy.exe',
                      f"https://github.com/caddyserver/caddy/releases/download/v{caddy['version']}/{caddy_stem}.zip",
                      caddy['binarySha256'], 'caddy.exe')
        stage_runtime(root, staging, 'esbuild.exe',
                      f"https://registry.npmjs.org/@esbuild/win32-x64/-/win32-x64-{esbuild['version']}.tgz",
                      esbuild['binarySha256'], 'package/esbuild.exe')
        stage_runtime(root, staging, 'gitea.exe',
                      f"https://dl.gitea.com/gitea/{gitea['version']}/{gitea_binary['name']}",
                      gitea_binary['sha256'])
        if not mail.exists() and not mail.is_symlink():
            stage_mail(staging, dependencies)

        for binary in staging.glob('*.exe'):
            binary.rename(root / 'runtime' / binary.name)
        if (staging / 'nodemailer').exists():
            mail.parent.mkdir(parents=True, exist_ok=True)
            (staging / 'nodemailer').rename(mail)
    check_runtime(read, dependencies)
    print('Verified Windows x64 runtime and mail dependency.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, default=ROOT)
    args = parser.parse_args()
    try:
        prepare(args.project.resolve(strict=True))
    except (ReleaseError, OSError, ValueError, KeyError, tarfile.TarError, zipfile.BadZipFile) as error:
        parser.exit(1, f'Full package preparation failed: {error}\n')


if __name__ == '__main__':
    main()
