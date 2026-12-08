idf_component_register(SRCS "main.cpp" INCLUDE_DIRS ".")
# Serial on the S3's own USB port (the one the PCB's USB-C goes to), as "USB CDC On Boot" in the Arduino IDE
target_compile_definitions(${COMPONENT_LIB} PRIVATE ARDUINO_USB_MODE=1 ARDUINO_USB_CDC_ON_BOOT=1)
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-missing-field-initializers)
