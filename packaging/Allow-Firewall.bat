@echo off
rem J-TrafficAnalysis: allow incoming test traffic in Windows Defender Firewall.
rem Run once on each PC. Asks for administrator rights.
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
set EXE=%~dp0J-TrafficAnalysis.exe
netsh advfirewall firewall delete rule name="J-TrafficAnalysis" >nul 2>&1
rem Also remove the rules added by versions before the rename.
netsh advfirewall firewall delete rule name="TrafficAnalysis" >nul 2>&1
netsh advfirewall firewall delete rule name="Traffic-Test" >nul 2>&1
netsh advfirewall firewall add rule name="J-TrafficAnalysis" dir=in action=allow program="%EXE%" enable=yes profile=any >nul
netsh advfirewall firewall add rule name="J-TrafficAnalysis" dir=in action=allow protocol=TCP localport=5210 enable=yes profile=any >nul
netsh advfirewall firewall add rule name="J-TrafficAnalysis" dir=in action=allow protocol=UDP localport=5210-5338 enable=yes profile=any >nul
echo.
echo J-TrafficAnalysis firewall rules added (TCP 5210, UDP 5210-5338, J-TrafficAnalysis.exe).
echo.
pause
