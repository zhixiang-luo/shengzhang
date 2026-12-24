#!/usr/bin/env python3
"""Upload a signed Shengzhang APK to the public release prefix in OSS."""

from __future__ import annotations

import argparse
import base64
import email.utils
import hashlib
import hmac
import http.client
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import zipfile
from pathlib import Path

BUCKET = "shengzhang-releases"
ENDPOINT = "oss-cn-beijing.aliyuncs.com"
OSS_HOST = f"{BUCKET}.{ENDPOINT}"
CDN_HOST = "download.bigai.xin"
KEYCHAIN_ID_SERVICE = "sz-oss-release-upload-id"
KEYCHAIN_SECRET_SERVICE = "sz-oss-release-upload-secret"
MIN_APK_BYTES = 50 * 1024 * 1024
CHUNK_SIZE = 1024 * 1024
VERSION_PATTERN = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$")
RELEASE_CERT = "d0249dc6bbe850212eccad3d16ef28eb9b245edcba1aba8bf9f572a767230955"

APK_SIGNATURE_BLOCK_MAGIC = b"APK Sig Block 42"
APK_SIGNATURE_SCHEMES = {
    0x7109871A: "v2",
    0xF05368C0: "v3",
    0x1B93AD61: "v3.1",
}


class UploadError(RuntimeError):
    pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Upload a signed APK to shengzhang-releases/releases/.",
    )
    parser.add_argument("apk", type=Path, help="signed APK path")
    parser.add_argument("version", help="release version, for example 0.3.3")
    parser.add_argument(
        "--force",
        action="store_true",
        help="allow overwriting an existing versioned object",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="validate the APK and print the target without using credentials",
    )
    return parser.parse_args()


def android_tool(tool: str, *args: str) -> str:
    sdk = os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT")
    version = os.getenv("ANDROID_BUILD_TOOLS", "36.0.0")
    local = Path(sdk) / "build-tools" / version / tool if sdk else None
    executable = str(local) if local and local.is_file() else shutil.which(tool)
    if not executable:
        raise UploadError(f"缺少 Android SDK 工具 {tool}，请设置 ANDROID_HOME 和 ANDROID_BUILD_TOOLS")
    try:
        return subprocess.run([executable, *args], capture_output=True, text=True,
                              check=True, timeout=90).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise UploadError(f"{tool} 校验失败，停止发布") from exc


def validate_release_identity(path: Path, version: str) -> None:
    badging = android_tool("aapt", "dump", "badging", str(path))
    package = re.search(r"^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", badging, re.M)
    if not package or package[1] != "com.shengzhang.ledger" or "application-debuggable" in badging:
        raise UploadError("拒绝发布非正式包名或可调试的 APK")
    if package[3] != version:
        raise UploadError(f"APK 版本 {package[3]} 与上传版本 {version} 不一致")
    signing = android_tool("apksigner", "verify", "--print-certs", str(path))
    certificates = re.findall(
        r"^(?:Signer #\d+|V\d+(?:\.\d+)? Signer:) certificate SHA-256 digest: ([a-fA-F0-9]+)$",
        signing,
        re.M,
    )
    if [item.lower() for item in certificates] != [RELEASE_CERT]:
        raise UploadError("APK 签名证书与正式版不一致")
    manifest = android_tool("aapt", "dump", "xmltree", str(path), "AndroidManifest.xml")
    if not re.search(r'"expo-channel-name"\s*:\s*"production"', manifest.replace(r'\"', '"')):
        raise UploadError("APK 未使用 production 更新通道")
    print(f"正式 APK 已核验 {package[1]} {version} ({package[2]}) production")


def validate_apk(path: Path, version: str) -> None:
    if not path.is_file():
        raise UploadError(f"APK 不存在: {path}")
    if path.suffix.lower() != ".apk":
        raise UploadError(f"文件不是 .apk: {path}")
    if path.stat().st_size < MIN_APK_BYTES:
        raise UploadError(f"APK 小于 50 MB，拒绝发布: {path.stat().st_size} bytes")
    if not zipfile.is_zipfile(path):
        raise UploadError("文件不是有效 ZIP/APK")
    with zipfile.ZipFile(path) as archive:
        try:
            archive.getinfo("AndroidManifest.xml")
        except KeyError as error:
            raise UploadError("APK 缺少 AndroidManifest.xml") from error
    schemes = apk_signing_schemes(path)
    validate_release_identity(path, version)
    print(f"APK 签名块: {'+'.join(schemes)}")


def apk_signing_schemes(path: Path) -> list[str]:
    size = path.stat().st_size
    if size < 32:
        raise UploadError("APK 文件过小，无法检查签名")

    with path.open("rb") as apk:
        apk.seek(max(0, size - 65557))
        tail = apk.read()
        eocd_offset = tail.rfind(b"PK\x05\x06")
        if eocd_offset < 0 or eocd_offset + 22 > len(tail):
            raise UploadError("APK 缺少 ZIP 中央目录结尾记录")

        central_directory_offset = struct.unpack_from("<I", tail, eocd_offset + 16)[0]
        if central_directory_offset < 32 or central_directory_offset > size:
            raise UploadError("APK 中央目录偏移无效")

        apk.seek(central_directory_offset - 16)
        if apk.read(16) != APK_SIGNATURE_BLOCK_MAGIC:
            raise UploadError("APK 不含 v2/v3 签名块，拒绝发布")

        apk.seek(central_directory_offset - 24)
        block_size = struct.unpack("<Q", apk.read(8))[0]
        block_start = central_directory_offset - block_size - 8
        if block_start < 0:
            raise UploadError("APK 签名块大小无效")

        apk.seek(block_start)
        if struct.unpack("<Q", apk.read(8))[0] != block_size:
            raise UploadError("APK 签名块头尾长度不一致")

        pair_offset = block_start + 8
        pair_end = central_directory_offset - 24
        schemes: set[int] = set()
        while pair_offset < pair_end:
            apk.seek(pair_offset)
            raw_length = apk.read(8)
            if len(raw_length) != 8:
                raise UploadError("APK 签名块提前结束")
            pair_length = struct.unpack("<Q", raw_length)[0]
            if pair_length < 4 or pair_offset + 8 + pair_length > pair_end:
                raise UploadError("APK 签名块条目长度无效")
            pair_id = struct.unpack("<I", apk.read(4))[0]
            if pair_id in APK_SIGNATURE_SCHEMES:
                schemes.add(pair_id)
            pair_offset += 8 + pair_length

    if not schemes:
        raise UploadError("APK 不含可识别的 v2/v3 签名块，拒绝发布")
    return [APK_SIGNATURE_SCHEMES[value] for value in sorted(schemes)]


def hash_file(path: Path) -> tuple[str, str]:
    sha256 = hashlib.sha256()
    md5 = hashlib.md5()
    with path.open("rb") as apk:
        while chunk := apk.read(CHUNK_SIZE):
            sha256.update(chunk)
            md5.update(chunk)
    return sha256.hexdigest(), md5.hexdigest()


def keychain_secret(service: str) -> str:
    try:
        result = subprocess.run(
            ["security", "find-generic-password", "-s", service, "-w"],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError as error:
        raise UploadError("找不到 macOS security 命令") from error
    if result.returncode != 0:
        raise UploadError(
            f"无法读取钥匙串条目 {service}；请确认本机 Keychain 中有该受限凭据",
        )
    value = result.stdout.rstrip("\n")
    if len(value) < 16:
        raise UploadError(f"钥匙串条目 {service} 为空")
    return value


def signed_headers(
    method: str,
    resource: str,
    access_key_id: str,
    access_key_secret: str,
    *,
    content_md5: str = "",
    content_type: str = "",
) -> dict[str, str]:
    request_date = email.utils.formatdate(usegmt=True)
    string_to_sign = "\n".join(
        [method, content_md5, content_type, request_date, resource],
    )
    digest = hmac.new(
        access_key_secret.encode("utf-8"),
        string_to_sign.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    signature = base64.b64encode(digest).decode("ascii")
    return {
        "Date": request_date,
        "Authorization": f"OSS {access_key_id}:{signature}",
    }


def oss_head(
    object_name: str,
    access_key_id: str,
    access_key_secret: str,
) -> tuple[int, dict[str, str], bytes]:
    resource = f"/{BUCKET}/{object_name}"
    connection = http.client.HTTPSConnection(OSS_HOST, 443, timeout=60)
    try:
        connection.request(
            "HEAD",
            f"/{object_name}",
            headers=signed_headers(
                "HEAD",
                resource,
                access_key_id,
                access_key_secret,
            ),
        )
        response = connection.getresponse()
        body = response.read()
        return response.status, dict(response.getheaders()), body
    finally:
        connection.close()


def upload_object(
    path: Path,
    object_name: str,
    content_md5: str,
    access_key_id: str,
    access_key_secret: str,
    content_disposition: str,
) -> str:
    resource = f"/{BUCKET}/{object_name}"
    content_type = "application/vnd.android.package-archive"
    size = path.stat().st_size
    headers = signed_headers(
        "PUT",
        resource,
        access_key_id,
        access_key_secret,
        content_md5=content_md5,
        content_type=content_type,
    )
    headers.update(
        {
            "Content-Type": content_type,
            "Content-MD5": content_md5,
            "Content-Length": str(size),
            "Content-Disposition": content_disposition,
        },
    )

    connection = http.client.HTTPSConnection(OSS_HOST, 443, timeout=120)
    try:
        connection.putrequest(
            "PUT",
            f"/{object_name}",
            skip_host=False,
            skip_accept_encoding=True,
        )
        for name, value in headers.items():
            connection.putheader(name, value)
        connection.endheaders()

        sent = 0
        last_report = 0
        with path.open("rb") as apk:
            while chunk := apk.read(CHUNK_SIZE):
                connection.send(chunk)
                sent += len(chunk)
                percent = sent * 100 // size
                if percent >= last_report + 10 or sent == size:
                    print(f"上传进度: {percent}%", file=sys.stderr)
                    last_report = percent

        response = connection.getresponse()
        body = response.read()
        if response.status != 200:
            detail = body.decode("utf-8", errors="replace")[:500]
            raise UploadError(
                f"OSS 上传失败: HTTP {response.status} {response.reason}: {detail}",
            )
        return response.getheader("ETag", "").strip('"')
    finally:
        connection.close()


def public_head(host: str, path: str) -> tuple[int, dict[str, str]]:
    connection = http.client.HTTPSConnection(host, 443, timeout=30)
    try:
        connection.request("HEAD", path)
        response = connection.getresponse()
        response.read()
        return response.status, dict(response.getheaders())
    finally:
        connection.close()


def require_remote_size(headers: dict[str, str], expected: int, source: str) -> None:
    actual = headers.get("Content-Length")
    if actual != str(expected):
        raise UploadError(
            f"{source} 大小不一致: expected={expected}, actual={actual}",
        )


def main() -> int:
    sys.stdout.reconfigure(line_buffering=True)
    args = parse_args()
    if not VERSION_PATTERN.fullmatch(args.version):
        raise UploadError(f"版本号格式无效: {args.version}")

    apk = args.apk.resolve()
    validate_apk(apk, args.version)
    size = apk.stat().st_size
    sha256, md5_hex = hash_file(apk)
    object_name = f"releases/shengzhang-{args.version}-preview.apk"
    object_url = f"oss://{BUCKET}/{object_name}"
    cdn_url = f"https://{CDN_HOST}/{object_name}"

    print(f"APK: {apk}")
    print(f"大小: {size} bytes")
    print(f"SHA-256: {sha256}")
    print(f"对象: {object_url}")
    print(f"CDN: {cdn_url}")

    if args.check_only:
        print("检查通过；未读取凭据，未上传。")
        return 0

    access_key_id = keychain_secret(KEYCHAIN_ID_SERVICE)
    access_key_secret = keychain_secret(KEYCHAIN_SECRET_SERVICE)
    try:
        status, headers, body = oss_head(
            object_name,
            access_key_id,
            access_key_secret,
        )
        if status == 200 and not args.force:
            raise UploadError(
                f"对象已存在，拒绝覆盖: {object_url}；确需覆盖请加 --force",
            )
        if status not in (200, 404):
            detail = body.decode("utf-8", errors="replace")[:500]
            raise UploadError(f"OSS 预检失败: HTTP {status}: {detail}")

        remote_etag = upload_object(
            apk,
            object_name,
            base64.b64encode(bytes.fromhex(md5_hex)).decode("ascii"),
            access_key_id,
            access_key_secret,
            f'attachment; filename="shengzhang-{args.version}.apk"',
        )
        if remote_etag.lower() != md5_hex:
            raise UploadError(
                f"OSS ETag 与本地 MD5 不一致: expected={md5_hex}, actual={remote_etag}",
            )
        print(f"OSS ETag: {remote_etag}")

        status, headers, body = oss_head(
            object_name,
            access_key_id,
            access_key_secret,
        )
        if status != 200:
            detail = body.decode("utf-8", errors="replace")[:500]
            raise UploadError(f"上传后 OSS HEAD 失败: HTTP {status}: {detail}")
        require_remote_size(headers, size, "OSS")
    finally:
        access_key_id = ""
        access_key_secret = ""

    for attempt in range(1, 7):
        try:
            status, headers = public_head(CDN_HOST, f"/{object_name}")
        except OSError as error:
            if attempt == 6:
                raise UploadError(f"CDN 校验连接失败: {error}") from error
            time.sleep(2)
            continue
        if status == 200:
            require_remote_size(headers, size, "CDN")
            break
        if attempt == 6:
            raise UploadError(
                f"上传成功，但 CDN 尚未返回 200: HTTP {status}；"
                "若覆盖了同版本路径，请刷新 CDN 缓存",
            )
        time.sleep(2)

    print("上传并校验完成。")
    print(f"正式下载: {cdn_url}?download=latest&version={args.version}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except UploadError as error:
        print(f"错误: {error}", file=sys.stderr)
        raise SystemExit(1) from error
