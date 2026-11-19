param([int]$Port = 8001)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:PYTHONUTF8 = '1'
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
exit $LASTEXITCODE
