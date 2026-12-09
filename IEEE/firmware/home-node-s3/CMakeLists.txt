# HomeNode S3: ESP-IDF 5.5 + Arduino as a component + esp-sr 2.6.2 ("Hey Nova"). See README.md.
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# Serial on the S3's own USB port (the one the PCB's USB-C goes to), as "USB CDC On Boot" in the Arduino IDE.
# For every component, the Arduino core included: it only builds HWCDCSerial (what Serial is then) with these.
idf_build_set_property(COMPILE_DEFINITIONS "ARDUINO_USB_MODE=1" APPEND)
idf_build_set_property(COMPILE_DEFINITIONS "ARDUINO_USB_CDC_ON_BOOT=1" APPEND)
project(home-node-s3)
