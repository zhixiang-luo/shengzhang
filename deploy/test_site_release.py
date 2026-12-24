"""Keep the download buttons, app update dialog and release guide in sync."""
import json
import re
import shlex
import unittest
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / 'deploy' / 'site'


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.files = []
        self.ids = set()
        self.downloads = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if 'id' in attrs:
            self.ids.add(attrs['id'])
        if 'data-screen' in attrs:
            self.files.append('assets/screens/' + attrs['data-screen'] + '.png')
        if tag == 'a' and 'href' in attrs:
            self.links.append(attrs['href'])
            if 'download' in attrs:
                self.downloads.append(attrs['href'])
        for key in ('href', 'src'):
            if (attrs.get(key) or '').startswith('./'):
                self.files.append(urlsplit(attrs[key]).path)


class ReleasePageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.version = json.loads((ROOT / 'apps/mobile/app.json').read_text())['expo']['version']
        cls.example = {}
        for line in (ROOT / '.env.example').read_text().splitlines():
            if line.startswith('APP_UPDATE_ANDROID_'):
                key, value = line.split('=', 1)
                cls.example[key] = shlex.split(value)[0]
        cls.page = Page()
        cls.page.feed((SITE / 'index.html').read_text())
        cls.config = (ROOT / 'services/api/src/config.ts').read_text()

    def test_release_sources_agree(self):
        for name in ('package.json', 'apps/mobile/package.json'):
            self.assertEqual(json.loads((ROOT / name).read_text())['version'], self.version)
        self.assertEqual(self.example['APP_UPDATE_ANDROID_LATEST_VERSION'], self.version)
        self.assertRegex(self.config, r"APP_UPDATE_ANDROID_LATEST_VERSION:[^,]+\.default\('" +
                         re.escape(self.version) + r"'\)")
        tag = 'https://github.com/zhixiang-luo/shengzhang/releases/tag/v' + self.version
        self.assertIn(tag, self.page.links)
        self.assertIn(tag, (ROOT / 'README.md').read_text())

    def test_download_and_guide(self):
        url = self.example['APP_UPDATE_ANDROID_DOWNLOAD_URL']
        self.assertEqual(urlsplit(url).scheme, 'https')
        self.assertIn(self.version, urlsplit(url).path)
        self.assertTrue(urlsplit(url).path.endswith('.apk'))
        self.assertIn("'" + url + "'", self.config)
        self.assertGreaterEqual(len(self.page.downloads), 2)
        self.assertEqual(set(self.page.downloads), {url})
        notes = json.loads(self.example['APP_UPDATE_ANDROID_RELEASE_NOTES'])
        self.assertTrue(0 < len(notes) <= 6)
        for note in notes:
            self.assertTrue(0 < len(note) <= 120)
            self.assertIn(note, self.config)
        guide = (ROOT / 'docs' / '发布' / (self.version + '.md')).read_text()
        for text in (guide, ''.join(notes), (SITE / 'index.html').read_text()):
            self.assertIn('备份', text)
            self.assertIn('覆盖安装', text)
            self.assertIn('不要', text)
            self.assertIn('卸载', text)

    def test_navigation_and_assets(self):
        for link in self.page.links:
            if link.startswith('#'):
                self.assertIn(link[1:], self.page.ids)
        for filename in self.page.files:
            self.assertTrue((SITE / filename).is_file(), filename)
