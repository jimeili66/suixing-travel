"""Windows local edition. Run from an extracted, writable folder."""
import json
import os
from pathlib import Path
import socket
import sys
import threading
import time
from urllib.request import build_opener, ProxyHandler
import webbrowser

ROOT = Path(__file__).resolve().parent
HOST = '127.0.0.1'
PORT = 18081
ORIGIN = f'http://{HOST}:{PORT}'
HOME = ORIGIN + '/index.html#home'


def running():
    try:
        client = build_opener(ProxyHandler({}))
        with client.open(ORIGIN + '/api/health', timeout=1) as response:
            if json.loads(response.read(4096))['data']['status'] != 'ok':
                return False
        with client.open(ORIGIN + '/index.html', timeout=1) as response:
            return '随行智旅' in response.read(8192).decode('utf-8', 'ignore')
    except (OSError, ValueError, KeyError, TypeError):
        return False


def show_home():
    print(f'随行智旅已就绪。若浏览器没有自动打开，请访问 {HOME}', flush=True)
    if '--no-browser' not in sys.argv:
        webbrowser.open(HOME)


def main():
    os.chdir(ROOT)
    listener = socket.socket()
    try:
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind((HOST, PORT))
    except OSError:
        listener.close()
        if running():
            print('已检测到随行智旅，正在打开之前运行的版本。')
            show_home()
            return 0
        print('18081 端口不可用。请关闭占用该端口的应用后再启动。')
        return 1

    with listener:
        os.environ['ALLOWED_ORIGINS'] = ORIGIN
        import uvicorn
        from backend.app.application import create_app
        print('正在启动随行智旅。使用期间请保留此窗口，按 Ctrl+C 停止。', flush=True)
        app = create_app(data_dir=ROOT / 'data', uploads_dir=ROOT / 'uploads',
                         allowed_origins=[ORIGIN])
        server = uvicorn.Server(uvicorn.Config(app, host=HOST, port=PORT, ws='none',
                                              access_log=False, proxy_headers=False))

        def open_when_ready():
            while not server.started and not server.should_exit:
                time.sleep(.1)
            if server.started:
                show_home()

        threading.Thread(target=open_when_ready, daemon=True).start()
        server.run(sockets=[listener])
        return 0 if server.started else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
    except Exception:
        print('无法启动。请将整个压缩包解压到可写目录，并检查可选的 .env 配置。')
        raise
