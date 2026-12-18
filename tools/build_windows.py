"""Build the x64 ZIP on Windows using 64-bit Python 3.13 and an empty output folder."""
import hashlib
from pathlib import Path
import subprocess
import sys
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PYTHON = 'https://www.python.org/ftp/python/3.13.11/python-3.13.11-embed-amd64.zip'
SHA256 = '1ec066fb61ba5e8c73e29e048cd07c26850f74585e3a116005135b31b8004890'


def prepare(out):
    if sys.platform != 'win32' or sys.version_info[:2] != (3, 13) or sys.maxsize < 2**32:
        raise SystemExit('Run with 64-bit CPython 3.13 on Windows')
    out.mkdir(parents=True, exist_ok=False)
    with urlopen(PYTHON, timeout=120) as response:
        (out / 'python.zip').write_bytes(response.read())
    reqs = (ROOT / 'requirements.txt').read_text().splitlines()
    subprocess.run([sys.executable, '-m', 'pip', '--isolated', 'install', '--only-binary=:all:',
                    '--no-compile', '--target', str(out / 'packages'),
                    *[line for line in reqs if line and not line.startswith('pytest==')]], check=True)


def assemble(out):
    if hashlib.sha256((out / 'python.zip').read_bytes()).hexdigest() != SHA256:
        raise ValueError('Unexpected Python runtime checksum')
    destination = out / 'suixing-travel-windows-x64.zip'
    prefix = 'SuixingTravel/'
    sources = subprocess.check_output(
        ['git', 'ls-files', '-z', '--', 'backend/__init__.py', 'backend/app', 'backend/alembic', 'frontend'],
        cwd=ROOT).decode('utf-8').split('\0')
    with ZipFile(destination, 'x', compression=ZIP_DEFLATED, compresslevel=6) as package:
        for name in ['start.cmd', 'portable.py', 'alembic.ini', '.env.example', 'Windows使用说明.txt', *sources]:
            if name and not name.endswith('.test.mjs'):
                package.write(ROOT / name, prefix + name)
        package.write(ROOT / 'start.cmd', prefix + '启动随行智旅.cmd')
        with ZipFile(out / 'python.zip') as runtime:
            for name in runtime.namelist():
                if name != 'python313._pth':
                    package.writestr(prefix + 'runtime/' + name, runtime.read(name))
        package.writestr(prefix + 'runtime/python313._pth', 'python313.zip\n.\npackages\n..\n')
        for path in sorted((out / 'packages').rglob('*')):
            relative = path.relative_to(out / 'packages')
            if path.is_file() and relative.parts[0] not in ('bin', 'include') and '__pycache__' not in relative.parts:
                package.write(path, prefix + 'runtime/packages/' + relative.as_posix())
    with ZipFile(destination) as package:
        if package.testzip() or prefix + 'runtime/packages/fastapi/__init__.py' not in package.namelist():
            raise ValueError('Incomplete Windows package')
    print(destination, hashlib.sha256(destination.read_bytes()).hexdigest())


if __name__ == '__main__':
    target = Path(sys.argv[1]).resolve()
    prepare(target)
    assemble(target)
