#include "light.h"

#include "board_config.h"
#include "esp_log.h"

static const char *TAG = "light";
static bool s_on;

void light_init(void)
{
    gpio_config_t cfg = {
        .pin_bit_mask = 1ULL << LIGHT_GPIO,
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&cfg));
    light_set(false);
}

void light_set(bool on)
{
    s_on = on;
    gpio_set_level(LIGHT_GPIO, on ? LIGHT_ACTIVE_LEVEL : !LIGHT_ACTIVE_LEVEL);
    ESP_LOGI(TAG, "Lights %s", on ? "ON" : "OFF");
}

bool light_is_on(void)
{
    return s_on;
}
