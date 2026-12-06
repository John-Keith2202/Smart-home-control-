@echo off
rem Flash the complete firmware (app + ESP-SR speech model) to the ESP32-S3-WROOM-1-N8R8.
rem Usage:  flash.bat COM5        (needs:  pip install esptool)
rem Disconnect the 220 V mains before plugging in USB.
set PORT=%1
if "%PORT%"=="" set PORT=COM3
cd /d %~dp0
esptool --chip esp32s3 --port %PORT% --baud 921600 write-flash 0x0 voice_light_full_8MB.bin
