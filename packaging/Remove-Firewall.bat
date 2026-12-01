@echo off
rem TrafficAnalysis: remove the firewall rules added by Allow-Firewall.bat.
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
netsh advfirewall firewall delete rule name="TrafficAnalysis" >nul
rem Also remove the rule added by versions before the rename.
netsh advfirewall firewall delete rule name="Traffic-Test" >nul 2>&1
echo.
echo TrafficAnalysis firewall rules removed.
echo.
pause
