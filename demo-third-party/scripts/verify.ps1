# 第三方集成一键验证脚本
# 模拟第三方项目流程：构建画布包 -> npm install（file: 本地安装）-> 类型检查 -> 构建 -> 启动
# 用法：npm run verify  （或 powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify.ps1）

$ErrorActionPreference = 'Stop'

function Step($title) {
  Write-Host ""
  Write-Host "=== $title ===" -ForegroundColor Cyan
}

# 1. 构建画布包（确保 file: 安装的是最新产物）
Step "1/5 构建画布包 packages/canvas"
Push-Location ..\..\packages\canvas
npm run build
if ($LASTEXITCODE -ne 0) { Write-Host "画布包构建失败" -ForegroundColor Red; Pop-Location; exit 1 }
Pop-Location
Write-Host "画布包构建完成" -ForegroundColor Green

# 2. 通过 npm 安装（file: 协议从本地打包安装 @mirror/canvas，等价于安装发布到 registry 的包）
Step "2/5 npm install（安装 @mirror/canvas 及其依赖）"
npm install
if ($LASTEXITCODE -ne 0) { Write-Host "npm install 失败" -ForegroundColor Red; exit 1 }
Write-Host "依赖安装完成" -ForegroundColor Green

# 3. 类型检查：验证从包导入的类型/接口均可用（含 CanvasModelAdapter / CanvasManager）
Step "3/5 类型检查（vue-tsc --noEmit）"
npm run typecheck
if ($LASTEXITCODE -ne 0) { Write-Host "类型检查失败" -ForegroundColor Red; exit 1 }
Write-Host "类型检查通过" -ForegroundColor Green

# 4. 生产构建：验证打包链路（vite 解析包 exports、样式、peer 依赖）
Step "4/5 生产构建（vite build）"
npm run build
if ($LASTEXITCODE -ne 0) { Write-Host "构建失败" -ForegroundColor Red; exit 1 }
Write-Host "构建通过" -ForegroundColor Green

# 5. 启动开发服务器，浏览器打开 http://localhost:5173 验证双向调用
Step "5/5 启动开发服务器（按 Ctrl+C 停止）"
Write-Host "浏览器打开 http://localhost:5173 ，在右侧控制台操作按钮验证双向调用：" -ForegroundColor Yellow
Write-Host "  - 外部 → 画布：加节点 / 连线 / 撤销 / 序列化" -ForegroundColor Yellow
Write-Host "  - 画布 → 外部：调用 textToImage / generateScenes / saveProject（走第三方 adapter）" -ForegroundColor Yellow
npm run dev
