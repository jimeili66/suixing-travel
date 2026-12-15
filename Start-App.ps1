param([ValidateRange(1, 65535)][int]$Port = 18081)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:PYTHONUTF8 = '1'
$probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
try {
    $probe.ExclusiveAddressUse = $true
    $probe.Start()
} catch [System.Net.Sockets.SocketException] {
    [Console]::Error.WriteLine("本地端口 $Port 不可用（可能已占用或被 Windows 保留）。若预览已启动，请直接打开 http://127.0.0.1:$Port/index.html；否则运行 .\Start-App.ps1 -Port 18082，或指定其他空闲端口。")
    exit 1
} finally {
    $probe.Stop()
}
$projectPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $projectPython)) {
    python -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw '创建Python环境失败，请安装Python 3.11或更新版本。' }
    & $projectPython -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请检查网络并重新运行安装命令。' }
}
$env:ALLOWED_ORIGINS = "http://127.0.0.1:$Port,http://127.0.0.1:8765"
Write-Host "随行智旅：http://127.0.0.1:$Port/index.html"
Write-Host '首次进入可注册账号，或点击进入演示。按Ctrl+C停止服务。'
& $projectPython -m uvicorn backend.app.main:app --host 127.0.0.1 --port $Port
$launchCode = $LASTEXITCODE
if ($launchCode -ne 0) {
    [Console]::Error.WriteLine("预览启动失败（端口 $Port）。请查看上方错误；如端口不可用，可通过 -Port 指定其他空闲端口。")
}
exit $launchCode
