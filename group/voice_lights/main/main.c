#include "buzzer.h"
#include "display.h"
#include "light.h"
#include "settings.h"
#include "voice.h"

void app_main(void)
{
    settings_init();
    light_init();
    buzzer_start();
    display_start();
    voice_start();
}
