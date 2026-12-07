"""Isolated complete-program packaging tests, using synthetic data and binaries."""
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import zipfile

TOOLS = Path(__file__).resolve().parents[1]
ROOT = TOOLS.parents[1]
sys.path.insert(0, str(TOOLS))
from full import DEPENDENCY_ROOT, EXTRA_FILES, REQUIRED_DEPENDENCY, REQUIRED_PROFILE_FILES, build, verify
from release_lib import ReleaseError, json_bytes, load_policy, sha, strict_json


class FullProgramTests(unittest.TestCase):
    def setUp(self):
        self.area = ROOT / '.runtime/cleanup-20261119/full-tests'
        self.area.mkdir(parents=True, exist_ok=True)
        self.lab = Path(tempfile.mkdtemp(prefix='full-release-test-', dir=self.area))
        self.addCleanup(self.cleanup)
        self.project = self.lab / 'project'
        self.project.mkdir()
        self.policy = load_policy()
        self.policy.update(roots=['main/public', 'forge', 'tools/release'], requiredRoots=['main/public'],
                           files=['README.md', 'registration/package.json', 'registration/package-lock.json'],
                           requiredFiles=['main/public/app.js'], optionalIntegrationRoots=[])
        self.policy_file = self.lab / 'policy.json'
        self.policy_file.write_bytes(json_bytes(self.policy))
        for name in EXTRA_FILES + REQUIRED_PROFILE_FILES:
            self.write(name, b'# Synthetic fixture\n' if name.endswith('.py') else b'Synthetic fixture\n')
        for name in ('node', 'esbuild', 'caddy', 'gitea'):
            self.write('runtime/' + name + '.exe', b'MZ-synthetic-' + name.encode())
        runtime = {name: {'binarySha256': sha(self.read('runtime/' + name + '.exe'))} for name in ('node', 'esbuild', 'caddy')}
        self.write('runtime/THIRD-PARTY-MANIFEST.json', json_bytes(runtime))
        self.write('forge/release.json', json_bytes({'binaries': {'win32-x64': {'sha256': sha(self.read('runtime/gitea.exe'))}}}))
        self.write('README.md', b'# Program fixture\n')
        self.write('main/public/app.js', b'const ready = true;\n')
        self.write('main/public/data/event-flow.json', b'{"steps":[]}')
        for name in REQUIRED_DEPENDENCY:
            self.write(DEPENDENCY_ROOT + '/' + name, b'export default {};\n' if name.endswith('.js') else b'License fixture\n')
        self.write(DEPENDENCY_ROOT + '/package.json', json_bytes({'name': 'nodemailer', 'version': '10.0.11'}))
        self.write(DEPENDENCY_ROOT + '/dist/esm/mailer/index.js', b'export default {};\n')
        self.write('registration/package.json', json_bytes({'dependencies': {'nodemailer': '10.0.11'}}))
        self.write('registration/package-lock.json', json_bytes({'packages': {'node_modules/nodemailer': {'version': '10.0.11', 'integrity': 'sha512-fixture'}}}))
        dependency_root = self.project / DEPENDENCY_ROOT
        dependencies = {'format': 1, 'package': 'nodemailer', 'version': '10.0.11', 'integrity': 'sha512-fixture', 'files': [
            {'path': file.relative_to(dependency_root).as_posix(), 'size': file.stat().st_size, 'sha256': sha(file.read_bytes())}
            for file in sorted(dependency_root.rglob('*')) if file.is_file()
        ]}
        self.dependency_file = self.lab / 'dependencies.json'
        self.dependency_file.write_bytes(json_bytes(dependencies))
        self.write('tools/release/full-dependencies.json', json_bytes(dependencies))

    def cleanup(self):
        assert self.lab.parent.resolve() == self.area.resolve() and self.lab.name.startswith('full-release-test-') and not self.lab.is_symlink()
        shutil.rmtree(self.lab)

    def write(self, name, raw):
        file = self.project / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(raw)

    def read(self, name):
        return (self.project / name).read_bytes()

    def package(self, name='full.zip'):
        output = self.lab / name
        build(self.project, output, 'fixture.1', policy_file=self.policy_file, dependency_file=self.dependency_file)
        return output

    def test_complete_program_excludes_all_private_and_unapproved_sources(self):
        for name in ('data/settings.json', 'main/config/site.json', 'settings.json', '管理员密码.txt',
                     '.runtime/control.json', 'registration/.env', 'https/data/private.key',
                     'registration/node_modules/other/index.js', 'runtime/unapproved.exe'):
            self.write(name, b'private fixture must not ship')
        archive = self.package()
        with zipfile.ZipFile(archive) as package:
            names = package.namelist()
            self.assertIn('SRC-Web-IP/main/public/data/event-flow.json', names)
            self.assertIn('SRC-Web-IP/runtime/node.exe', names)
            self.assertIn('SRC-Web-IP/' + DEPENDENCY_ROOT + '/LICENSE', names)
            self.assertNotIn('SRC-Web-IP/data/settings.json', names)
            self.assertFalse(any('/other/' in name or 'private.key' in name or 'unapproved.exe' in name for name in names))
        self.assertTrue(verify(archive, policy_file=self.policy_file, dependency_file=self.dependency_file)['ok'])

    def test_missing_binary_and_checksum_mismatch_fail_before_output(self):
        binary = self.project / 'runtime/esbuild.exe'
        original = binary.read_bytes()
        binary.unlink()
        with self.assertRaises(ReleaseError):
            self.package()
        self.assertFalse((self.lab / 'full.zip').exists())
        binary.write_bytes(original + b'tamper')
        with self.assertRaises(ReleaseError):
            self.package()

    def test_dependency_version_and_transitive_dependency_mismatch_fail(self):
        self.write(DEPENDENCY_ROOT + '/package.json', json_bytes({'name': 'nodemailer', 'version': 'other'}))
        with self.assertRaises(ReleaseError):
            self.package()
        self.write(DEPENDENCY_ROOT + '/package.json', json_bytes({'name': 'nodemailer', 'version': '10.0.11', 'dependencies': {'other': '1'}}))
        with self.assertRaises(ReleaseError):
            self.package()

    def test_missing_transitive_file_and_unapproved_dependency_file_fail(self):
        mailer = self.project / DEPENDENCY_ROOT / 'dist/esm/mailer/index.js'
        original = mailer.read_bytes()
        mailer.unlink()
        with self.assertRaises(ReleaseError):
            self.package()
        mailer.write_bytes(original)
        self.write(DEPENDENCY_ROOT + '/credentials.json', b'{"synthetic":true}')
        with self.assertRaises(ReleaseError):
            self.package()

    def test_private_or_linked_extra_sources_are_rejected(self):
        self.write(DEPENDENCY_ROOT + '/.env', b'private fixture')
        with self.assertRaises(ReleaseError):
            self.package()
        (self.project / DEPENDENCY_ROOT / '.env').unlink()
        file = self.project / 'runtime/extra.exe'
        try:
            file.hardlink_to(self.project / 'runtime/node.exe')
        except OSError:
            self.skipTest('Host does not permit isolated hardlink fixtures')
        with self.assertRaises(ReleaseError):
            self.package()

    def test_reproducible_output_and_no_overwrite(self):
        first = self.package('first.zip')
        second = self.package('second.zip')
        self.assertEqual(first.read_bytes(), second.read_bytes())
        with self.assertRaises(ReleaseError):
            self.package('first.zip')

    def test_self_declared_business_file_is_rejected_even_with_valid_checksums(self):
        archive = self.package()
        with zipfile.ZipFile(archive) as package:
            files = {name: package.read(name) for name in package.namelist()}
            modes = {entry.filename: entry.external_attr for entry in package.infolist()}
        release = strict_json(files['SRC-Web-IP/RELEASE.json'])
        raw = b'{"private":"synthetic"}'
        name = 'data/fixture.json'
        release['files'].append({'path': name, 'size': len(raw), 'sha256': sha(raw), 'mode': '0644'})
        files['SRC-Web-IP/' + name] = raw
        files['SRC-Web-IP/RELEASE.json'] = json_bytes(release)
        with zipfile.ZipFile(archive, 'w') as package:
            for path, data in files.items():
                entry = zipfile.ZipInfo(path)
                entry.external_attr = modes.get(path, 0o100644 << 16)
                package.writestr(entry, data)
        digest = sha(archive.read_bytes())
        archive.with_suffix('.zip.sha256').write_text(digest + '  ' + archive.name + '\n')
        outside = strict_json(archive.with_suffix('.zip.manifest.json').read_bytes())
        outside.update(release)
        outside.update(archiveSize=archive.stat().st_size, archiveSha256=digest)
        archive.with_suffix('.zip.manifest.json').write_bytes(json_bytes(outside))
        with self.assertRaises(ReleaseError):
            verify(archive, policy_file=self.policy_file, dependency_file=self.dependency_file)


if __name__ == '__main__':
    unittest.main()
