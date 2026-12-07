"""Isolated tests: source exclusions, reproducibility, tamper checks and nested scans."""
import base64
import hashlib
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import zipfile
import zlib

TOOLS = Path(__file__).resolve().parents[1]
ROOT = TOOLS.parents[1]
sys.path.insert(0, str(TOOLS))
from build import build
from verify import verify
from release_lib import Inspector, ReleaseError, json_bytes, load_policy, sha


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.area = ROOT / '.runtime/cleanup-20261119/release-tests'
        self.area.mkdir(parents=True, exist_ok=True)
        self.lab = Path(tempfile.mkdtemp(prefix='code-release-test-', dir=self.area))
        self.addCleanup(self.cleanup)
        self.project = self.lab / 'project'
        self.project.mkdir()
        self.policy = load_policy()
        self.policy.update(roots=['main/public'], requiredRoots=['main/public'], files=['README.md', 'main/server.js'], requiredFiles=['README.md', 'main/server.js'], optionalIntegrationRoots=['mc-plugin'])
        self.policy_file = self.lab / 'policy.json'
        self.policy_file.write_bytes(json_bytes(self.policy))
        self.write('README.md', b'# Existing-data code update\n')
        self.write('main/server.js', b"'use strict';\n")
        self.write('main/public/app.js', b'const muted = false; const mutation = 1;\n')
        self.write('main/public/fonts/OFL.txt', b'Copyright and original font license.\n')

    def cleanup(self):
        assert self.lab.parent.resolve() == self.area.resolve() and self.lab.name.startswith('code-release-test-') and not self.lab.is_symlink()
        shutil.rmtree(self.lab)

    def write(self, relative, raw):
        file = self.project / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(raw)

    def package(self, name='code.zip', integrations=True):
        output = self.lab / name
        build(self.project, output, 'fixture.1', integrations=integrations, policy_file=self.policy_file)
        return output

    def test_code_only_excludes_business_credentials_tests_and_build_cache(self):
        for name in ['data/accounts.sqlite', 'main/data/private.json', 'main/config/private.json', 'main/public/.env', 'main/public/tests/fixture.js', 'main/public/build/cache.js', 'main/public/private.key', 'main/public/old.test.js']:
            self.write(name, b'fixture bytes must never be packaged')
        archive = self.package()
        with zipfile.ZipFile(archive) as package:
            names = package.namelist()
            self.assertIn('SRC-Web-IP/main/public/app.js', names)
            self.assertEqual(len(names), 5)
        report = verify(archive, policy_file=self.policy_file)
        self.assertTrue(report['ok'])
        self.assertFalse(report['dataIncluded'])

    def test_public_data_is_production_source_and_not_a_business_snapshot(self):
        self.write('main/public/data/event-flow.json', b'{"steps":[]}')
        archive = self.package()
        with zipfile.ZipFile(archive) as package:
            self.assertIn('SRC-Web-IP/main/public/data/event-flow.json', package.namelist())
        self.assertTrue(verify(archive, policy_file=self.policy_file)['ok'])

    def test_explicit_release_tools_are_included_without_their_tests_or_cache(self):
        self.policy['roots'].append('tools/release')
        self.policy['requiredFiles'].append('tools/release/build.py')
        self.policy_file.write_bytes(json_bytes(self.policy))
        self.write('tools/release/build.py', b'print("code builder")\n')
        self.write('tools/release/tests/fixture.py', b'print("not in release")\n')
        self.write('tools/release/__pycache__/module.pyc', b'cache')
        archive = self.package()
        with zipfile.ZipFile(archive) as package:
            self.assertIn('SRC-Web-IP/tools/release/build.py', package.namelist())
            self.assertFalse(any('/tests/' in name or '/__pycache__/' in name for name in package.namelist()))
        self.assertTrue(verify(archive, policy_file=self.policy_file)['ok'])

    def test_repeated_build_is_reproducible_and_delivered_artifacts_are_not_overwritten(self):
        first = self.package('first.zip')
        second = self.package('second.zip')
        self.assertEqual(first.read_bytes(), second.read_bytes())
        original = first.read_bytes()
        with self.assertRaises(ReleaseError):
            self.package('first.zip')
        self.assertEqual(first.read_bytes(), original)

    def test_optional_integration_archive_is_kept_by_default(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as jar:
            jar.writestr('plugin.yml', 'name: SRC\nversion: fixture\n')
        self.write('mc-plugin/plugin.jar', stream.getvalue())
        first = self.package('with.zip')
        second = self.package('without.zip', integrations=False)
        with zipfile.ZipFile(first) as package:
            self.assertIn('SRC-Web-IP/mc-plugin/plugin.jar', package.namelist())
        with zipfile.ZipFile(second) as package:
            self.assertNotIn('SRC-Web-IP/mc-plugin/plugin.jar', package.namelist())
        self.assertEqual(verify(first, policy_file=self.policy_file)['nestedArchivesScanned'], 1)

    def test_outer_hash_manifest_and_unlisted_payload_tampering_are_rejected(self):
        archive = self.package()
        sidecar = archive.with_suffix('.zip.sha256')
        sidecar.write_text('0' * 64 + '  ' + archive.name + '\n')
        with self.assertRaises(ReleaseError):
            verify(archive, policy_file=self.policy_file)
        with zipfile.ZipFile(archive, 'a') as package:
            package.writestr('SRC-Web-IP/data/forbidden.json', '{}')
        digest = sha(archive.read_bytes())
        sidecar.write_text(digest + '  ' + archive.name + '\n')
        metadata = archive.with_suffix('.zip.manifest.json')
        value = json.loads(metadata.read_text())
        value.update(archiveSha256=digest, archiveSize=archive.stat().st_size)
        metadata.write_bytes(json_bytes(value))
        with self.assertRaises(ReleaseError):
            verify(archive, policy_file=self.policy_file)

    def test_nested_unsafe_paths_duplicates_and_development_content_are_rejected(self):
        prohibited = bytes.fromhex('6c6f63616c2d64656275672d61646d696e')
        for members in [[('../escape.js', b'code')], [('A.json', b'{}'), ('a.json', b'{}')], [('page.html', prohibited)], [('.env', b'private fixture')]]:
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, 'w') as nested:
                for name, raw in members:
                    nested.writestr(name, raw)
            with self.assertRaises(ReleaseError):
                Inspector().inspect('main/public/downloads/nested.zip', stream.getvalue())

    def test_brand_rules_reject_real_branding_without_matching_normal_identifiers_or_copyright(self):
        brand = bytes.fromhex('6d75746d632e6c697665')
        word = bytes.fromhex('4d5554')
        for raw in [b'https://' + brand, b'<title>' + word + b'</title>']:
            with self.assertRaises(ReleaseError):
                Inspector().inspect('main/public/page.html', raw)
        for suffix in ['.java', '.kt', '.kts']:
            with self.assertRaises(ReleaseError):
                Inspector().inspect('director-mod/src/main/Example' + suffix, b'class ' + word + b' {}')
        Inspector().inspect('main/public/app.js', b'const muted = true; const mutation = 1;')
        Inspector().inspect('main/public/vendor/component/LICENSE', b'Copyright ' + word + b' original third-party attribution ' + brand)

    def test_embedded_update_source_is_decoded_and_scanned(self):
        prohibited = bytes.fromhex('6c6f63616c2d64656275672d61646d696e')
        content = {'files': [{'path': 'main/public/a.js', 'size': len(prohibited), 'sha256': sha(prohibited), 'content': base64.b64encode(prohibited).decode()}]}
        raw = json.dumps(content).encode()
        packed = zlib.compress(raw)
        source = '\n'.join(['PAYLOAD_BASE64 = ' + repr(base64.b64encode(packed).decode()), 'COMPRESSED_SHA256 = ' + repr(sha(packed)), 'PAYLOAD_SHA256 = ' + repr(sha(raw))])
        with self.assertRaises(ReleaseError):
            Inspector().inspect('tools/update.py', source.encode())

    def test_selected_linked_source_is_rejected(self):
        file = self.project / 'main/public/app.js'
        linked = self.project / 'main/public/copy.js'
        try:
            linked.hardlink_to(file)
        except OSError:
            self.skipTest('Host does not permit creating an isolated hardlink fixture')
        with self.assertRaises(ReleaseError):
            self.package()


if __name__ == '__main__':
    unittest.main()
