"""Offline tests. No Keychain, cloud access or production APK required."""
import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("release", Path(__file__).with_name("oss-release-upload.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
BADGING = "package: name='com.shengzhang.ledger' versionCode='41' versionName='0.3.3'"
CERT = f"Signer #1 certificate SHA-256 digest: {release.RELEASE_CERT}"
V2_CERT = f"V2 Signer: certificate SHA-256 digest: {release.RELEASE_CERT}"
MANIFEST = r'android:value="{\"expo-channel-name\":\"production\"}"'


class ReleaseIdentityTests(unittest.TestCase):
    def check(self, badging=BADGING, certificate=CERT, manifest=MANIFEST):
        with patch.object(release, "android_tool", side_effect=[badging, certificate, manifest]):
            release.validate_release_identity(Path("synthetic.apk"), "0.3.3")

    def test_accepts_release(self):
        self.check()

    def test_accepts_current_build_tools_certificate_format(self):
        self.check(certificate=V2_CERT)

    def test_blocks_wrong_apk_before_upload(self):
        for badging in [BADGING.replace("ledger", "ledger.rc034"), BADGING.replace("0.3.3", "0.3.4"),
                        BADGING + "\napplication-debuggable"]:
            with self.subTest(badging=badging), self.assertRaises(release.UploadError):
                self.check(badging=badging)

    def test_rejects_untrusted_or_ambiguous_signers(self):
        for certificate in ["", CERT.replace(release.RELEASE_CERT, "0" * 64), CERT + "\n" + CERT]:
            with self.subTest(certificate=certificate), self.assertRaises(release.UploadError):
                self.check(certificate=certificate)

    def test_rejects_missing_or_preview_channel(self):
        for manifest in ["", MANIFEST.replace("production", "preview")]:
            with self.subTest(manifest=manifest), self.assertRaises(release.UploadError):
                self.check(manifest=manifest)
