#include "voice.h"

#include <stdlib.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "driver/i2s_std.h"
#include "esp_afe_sr_iface.h"
#include "esp_afe_sr_models.h"
#include "esp_mn_iface.h"
#include "esp_mn_models.h"
#include "esp_mn_speech_commands.h"
#include "model_path.h"
#include "board_config.h"
#include "buzzer.h"
#include "display.h"
#include "light.h"

static const char *TAG = "voice";

enum {
    CMD_LIGHTS_ON = 1,
    CMD_LIGHTS_OFF,
    CMD_TOGGLE,
    CMD_GOOD_MORNING,
    CMD_GOOD_NIGHT,
    CMD_HELLO,
    CMD_LOVE,
    CMD_PARTY,
    CMD_MUTE,
    CMD_UNMUTE,
    CMD_SLEEP,
    CMD_DIMMER,
    CMD_BRIGHTER,
};

// Phonemes use esp-sr's MultiNet alphabet (generate new ones with esp-sr/tool/multinet_g2p.py).
static const struct {
    int id;
    const char *text;
    const char *phonemes;
} s_commands[] = {
    { CMD_LIGHTS_ON,  "lights on",              "LiTS nN" },
    { CMD_LIGHTS_ON,  "turn on the light",      "TkN nN jc LiT" },
    { CMD_LIGHTS_ON,  "turn on the lights",     "TkN nN jc LiTS" },
    { CMD_LIGHTS_ON,  "turn the lights on",     "TkN jc LiTS nN" },
    { CMD_LIGHTS_ON,  "switch on the lights",   "SWgp nN jc LiTS" },
    { CMD_LIGHTS_OFF, "lights off",             "LiTS eF" },
    { CMD_LIGHTS_OFF, "turn off the light",     "TkN eF jc LiT" },
    { CMD_LIGHTS_OFF, "turn off the lights",    "TkN eF jc LiTS" },
    { CMD_LIGHTS_OFF, "turn the lights off",    "TkN jc LiTS eF" },
    { CMD_LIGHTS_OFF, "switch off the lights",  "SWgp eF jc LiTS" },
    { CMD_TOGGLE,     "toggle the lights",      "TnGcL jc LiTS" },
    { CMD_TOGGLE,     "toggle the light",       "TnGcL jc LiT" },
    { CMD_TOGGLE,     "toggle lights",          "TnGcL LiTS" },
    { CMD_TOGGLE,     "flip the lights",        "FLgP jc LiTS" },
    { CMD_GOOD_MORNING, "good morning",         "GwD MeRNgl" },
    { CMD_GOOD_NIGHT, "good night",             "GwD NiT" },
    { CMD_HELLO,      "hello",                  "hcLb" },
    { CMD_HELLO,      "hi there",               "hi jfR" },
    { CMD_LOVE,       "i love you",             "i LcV Yo" },
    { CMD_PARTY,      "party mode",             "PnRTm MbD" },
    { CMD_PARTY,      "lets party",             "LfTS PnRTm" },
    { CMD_MUTE,       "be quiet",               "Bm KWicT" },
    { CMD_MUTE,       "mute the sound",         "MYoT jc StND" },
    { CMD_UNMUTE,     "sound on",               "StND nN" },
    { CMD_UNMUTE,     "unmute",                 "cNMYoT" },
    { CMD_SLEEP,      "go to sleep",            "Gb To SLmP" },
    { CMD_DIMMER,     "dim the display",        "DgM jc DgSPLd" },
    { CMD_BRIGHTER,   "brighten the display",   "BRiTcN jc DgSPLd" },
};

static i2s_chan_handle_t s_rx;
static const esp_afe_sr_iface_t *s_afe;
static esp_afe_sr_data_t *s_afe_data;
static esp_mn_iface_t *s_mn;
static model_iface_data_t *s_mn_data;

static void mic_init(void)
{
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    ESP_ERROR_CHECK(i2s_new_channel(&chan_cfg, NULL, &s_rx));

    i2s_std_config_t std_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(16000),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = MIC_I2S_BCLK_GPIO,
            .ws = MIC_I2S_WS_GPIO,
            .dout = I2S_GPIO_UNUSED,
            .din = MIC_I2S_DIN_GPIO,
        },
    };
    std_cfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;     // INMP441 with L/R tied to GND
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(s_rx, &std_cfg));
    ESP_ERROR_CHECK(i2s_channel_enable(s_rx));
}

static void sr_init(void)
{
    srmodel_list_t *models = esp_srmodel_init("model");
    if (!models) {
        ESP_LOGE(TAG, "No speech models found -- was the 'model' partition flashed? (idf.py flash does it)");
        abort();
    }

    afe_config_t *afe_cfg = afe_config_init("M", models, AFE_TYPE_SR, AFE_MODE_LOW_COST);
    afe_cfg->aec_init = false;  // no speaker reference channel
    s_afe = esp_afe_handle_from_config(afe_cfg);
    s_afe_data = s_afe->create_from_config(afe_cfg);
    ESP_LOGI(TAG, "Wake word model: %s", esp_srmodel_filter(models, ESP_WN_PREFIX, NULL));

    char *mn_name = esp_srmodel_filter(models, ESP_MN_PREFIX, ESP_MN_ENGLISH);
    s_mn = esp_mn_handle_from_name(mn_name);
    s_mn_data = s_mn->create(mn_name, COMMAND_TIMEOUT_MS);
    ESP_LOGI(TAG, "Command model: %s", mn_name);

    esp_mn_commands_alloc(s_mn, s_mn_data);
    esp_mn_commands_clear();
    for (size_t i = 0; i < sizeof(s_commands) / sizeof(s_commands[0]); i++) {
        esp_mn_commands_phoneme_add(s_commands[i].id, s_commands[i].text, s_commands[i].phonemes);
    }
    esp_mn_error_t *err = esp_mn_commands_update();
    for (int i = 0; err && i < err->num; i++) {
        ESP_LOGW(TAG, "Rejected command: %s", err->phrases[i]->string);
    }
    s_mn->print_active_speech_commands(s_mn_data);
}

// Switches the light, or just acknowledges if it's already in that state
static void switch_lights(bool on)
{
    if (light_is_on() == on) {
        display_post(on ? UI_EVT_ALREADY_ON : UI_EVT_ALREADY_OFF);
        buzzer_play(BUZZ_ACK);
    } else {
        light_set(on);
        display_post(on ? UI_EVT_LIGHTS_ON : UI_EVT_LIGHTS_OFF);
        buzzer_play(on ? BUZZ_LIGHTS_ON : BUZZ_LIGHTS_OFF);
    }
}

static void run_command(int id)
{
    switch (id) {
    case CMD_LIGHTS_ON:
    case CMD_LIGHTS_OFF:
        switch_lights(id == CMD_LIGHTS_ON);
        break;
    case CMD_TOGGLE:
        switch_lights(!light_is_on());
        break;
    case CMD_GOOD_MORNING:
        light_set(true);
        display_post(UI_EVT_GOOD_MORNING);
        buzzer_play(BUZZ_LIGHTS_ON);
        break;
    case CMD_GOOD_NIGHT:
        light_set(false);
        display_post(UI_EVT_GOOD_NIGHT);
        buzzer_play(BUZZ_LIGHTS_OFF);
        break;
    case CMD_HELLO:
        display_post(UI_EVT_HELLO);
        buzzer_play(BUZZ_ACK);
        break;
    case CMD_LOVE:
        display_post(UI_EVT_LOVE);
        buzzer_play(BUZZ_ACK);
        break;
    case CMD_PARTY:
        display_post(UI_EVT_PARTY);
        buzzer_play(BUZZ_PARTY);
        break;
    case CMD_MUTE:
        buzzer_set_muted(true);
        display_post(UI_EVT_MUTED);
        break;
    case CMD_UNMUTE:
        buzzer_set_muted(false);
        display_post(UI_EVT_UNMUTED);
        buzzer_play(BUZZ_ACK);
        break;
    case CMD_SLEEP:
        display_post(UI_EVT_SLEEP);
        buzzer_play(BUZZ_ACK);
        break;
    case CMD_DIMMER:
    case CMD_BRIGHTER:
        display_post(id == CMD_DIMMER ? UI_EVT_DIMMER : UI_EVT_BRIGHTER);
        buzzer_play(BUZZ_ACK);
        break;
    }
}

// Microphone -> audio front end
static void feed_task(void *arg)
{
    int samples = s_afe->get_feed_chunksize(s_afe_data);
    int32_t *raw = malloc(samples * sizeof(int32_t));
    int16_t *pcm = malloc(samples * sizeof(int16_t));
    assert(raw && pcm && s_afe->get_feed_channel_num(s_afe_data) == 1);

    for (;;) {
        size_t got = 0;
        i2s_channel_read(s_rx, raw, samples * sizeof(int32_t), &got, portMAX_DELAY);
        for (int i = 0; i < samples; i++) {
            int32_t s = raw[i] >> MIC_SAMPLE_SHIFT;
            pcm[i] = s > INT16_MAX ? INT16_MAX : s < INT16_MIN ? INT16_MIN : s;
        }
        s_afe->feed(s_afe_data, pcm);
    }
}

// Audio front end -> wake word, then -> command recognition
static void detect_task(void *arg)
{
    bool listening = false;

    for (;;) {
        afe_fetch_result_t *res = s_afe->fetch(s_afe_data);
        if (!res || res->ret_value == ESP_FAIL) {
            continue;
        }

        if (!listening) {
            if (res->wakeup_state == WAKENET_DETECTED) {
                ESP_LOGI(TAG, "Wake word detected, listening for a command...");
                display_post(UI_EVT_WAKE);
                buzzer_play(BUZZ_WAKE);
                s_afe->disable_wakenet(s_afe_data);
                s_mn->clean(s_mn_data);
                listening = true;
            }
            continue;
        }

        esp_mn_state_t state = s_mn->detect(s_mn_data, res->data);
        if (state == ESP_MN_STATE_DETECTING) {
            continue;
        }

        if (state == ESP_MN_STATE_DETECTED) {
            esp_mn_results_t *r = s_mn->get_results(s_mn_data);
            ESP_LOGI(TAG, "Heard \"%s\" (command %d, prob %.2f)", r->string, r->command_id[0], r->prob[0]);
            run_command(r->command_id[0]);
        } else {
            ESP_LOGI(TAG, "No command heard");
            display_post(UI_EVT_NO_COMMAND);
            buzzer_play(BUZZ_NO_COMMAND);
        }
        s_afe->enable_wakenet(s_afe_data);
        listening = false;
    }
}

void voice_start(void)
{
    mic_init();
    sr_init();

    int afe_chunk = s_afe->get_fetch_chunksize(s_afe_data);
    int mn_chunk = s_mn->get_samp_chunksize(s_mn_data);
    if (afe_chunk != mn_chunk) {
        ESP_LOGE(TAG, "AFE chunk %d != MultiNet chunk %d", afe_chunk, mn_chunk);
        abort();
    }

    xTaskCreatePinnedToCore(feed_task, "sr_feed", 8 * 1024, NULL, 5, NULL, 0);
    xTaskCreatePinnedToCore(detect_task, "sr_detect", 8 * 1024, NULL, 5, NULL, 1);
}
