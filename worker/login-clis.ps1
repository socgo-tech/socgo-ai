Write-Host "=========================================================" -ForegroundColor Cyan
Write-Host "  SocGO AI Worker — Dang nhap 3 cong cu AI (goi thue bao)" -ForegroundColor Cyan
Write-Host "=========================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "[1/3] Dang nhap Claude Code (goi Claude.ai)..." -ForegroundColor Yellow
Write-Host "      Trinh duyet se mo -> anh Hai bam Dong y (Authorize)."
claude auth login --claudeai
Write-Host ""
Write-Host "[2/3] Dang nhap Codex CLI (goi ChatGPT)..." -ForegroundColor Yellow
Write-Host "      Trinh duyet se mo -> anh Hai dang nhap ChatGPT va bam Dong y."
codex login
Write-Host ""
Write-Host "[3/3] Dang nhap Gemini CLI (tai khoan Google)..." -ForegroundColor Yellow
Write-Host "      Chon 'Login with Google' -> trinh duyet mo -> bam Dong y -> sau do go /quit de thoat."
gemini
Write-Host ""
Write-Host "Hoan tat! Anh co the dong cua so nay." -ForegroundColor Green
