# HomeNode S3: ESP-IDF 5.5 + Arduino as a component + esp-sr 2.6.2 ("Hey Nova"). See README.md.
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# Serial on the S3's own USB port (the one the PCB's USB-C goes to), as "USB CDC On Boot" in the Arduino IDE.
# For every component, the Arduino core included: it only builds HWCDCSerial (what Serial is then) with these.
# A board plugged in through its USB-UART chip instead (e.g. a CH343 port, /dev/ttyACM0): build with
# `idf.py -DSERIAL_ON_UART=ON build` and Serial is UART0 (GPIO 43/44), the port that flashes. It sticks until -DSERIAL_ON_UART=OFF.
option(SERIAL_ON_UART "Serial on UART0 (the USB-UART chip) instead of the S3's own USB" OFF)
idf_build_set_property(COMPILE_DEFINITIONS "ARDUINO_USB_MODE=1" APPEND)
if(SERIAL_ON_UART)
  idf_build_set_property(COMPILE_DEFINITIONS "ARDUINO_USB_CDC_ON_BOOT=0" APPEND)
else()
  idf_build_set_property(COMPILE_DEFINITIONS "ARDUINO_USB_CDC_ON_BOOT=1" APPEND)
endif()
# Which commands: VOICE=luganda | english | both. Empty: what board.h says (Luganda). Keep each in its own build
# folder, so both stay ready to flash: idf.py -B build-english -DVOICE=english build, then -B build-english flash.
set(VOICE "" CACHE STRING "Voice commands: luganda, english or both (empty: board.h)")
if(VOICE STREQUAL "english")
  idf_build_set_property(COMPILE_DEFINITIONS "VOICE_LUGANDA=0" APPEND)
  idf_build_set_property(COMPILE_DEFINITIONS "VOICE_ENGLISH=1" APPEND)
elseif(VOICE STREQUAL "luganda")
  idf_build_set_property(COMPILE_DEFINITIONS "VOICE_LUGANDA=1" APPEND)
  idf_build_set_property(COMPILE_DEFINITIONS "VOICE_ENGLISH=0" APPEND)
elseif(VOICE STREQUAL "both")
  idf_build_set_property(COMPILE_DEFINITIONS "VOICE_LUGANDA=1" APPEND)
  idf_build_set_property(COMPILE_DEFINITIONS "VOICE_ENGLISH=1" APPEND)
elseif(NOT VOICE STREQUAL "")
  message(FATAL_ERROR "VOICE must be luganda, english or both, not \"${VOICE}\"")
endif()
project(home-node-s3-tflite)
