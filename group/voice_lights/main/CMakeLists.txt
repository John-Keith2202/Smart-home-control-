idf_component_register(SRCS "main.c" "light.c" "max7219.c" "display.c" "voice.c" "buzzer.c" "settings.c"
                       INCLUDE_DIRS "."
                       REQUIRES esp_driver_gpio esp_driver_spi esp_driver_i2s esp_driver_ledc esp_timer nvs_flash)
