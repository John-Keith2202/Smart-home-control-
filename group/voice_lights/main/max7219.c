#include "max7219.h"

#include <string.h>
#include "board_config.h"
#include "driver/spi_master.h"

#define REG_DIGIT0      0x01
#define REG_DECODE      0x09
#define REG_INTENSITY   0x0A
#define REG_SCAN_LIMIT  0x0B
#define REG_SHUTDOWN    0x0C
#define REG_TEST        0x0F

static spi_device_handle_t s_dev;
static int s_brightness = -1;

// Writes the same register on every chained module.
static void write_all(uint8_t reg, uint8_t val)
{
    uint8_t buf[MATRIX_NUM_MODULES * 2];
    for (int i = 0; i < MATRIX_NUM_MODULES; i++) {
        buf[i * 2] = reg;
        buf[i * 2 + 1] = val;
    }
    spi_transaction_t t = {
        .length = sizeof(buf) * 8,
        .tx_buffer = buf,
    };
    ESP_ERROR_CHECK(spi_device_polling_transmit(s_dev, &t));
}

// Applies MATRIX_MIRROR / MATRIX_ROTATION so any module orientation can be fixed in board_config.h
static void orient(const uint8_t in[8], uint8_t out[8])
{
    memset(out, 0, 8);
    for (int y = 0; y < 8; y++) {
        for (int x = 0; x < 8; x++) {
            if (!(in[y] & (0x80 >> x))) {
                continue;
            }
            int nx = MATRIX_MIRROR ? 7 - x : x;
            int ny = y;
            int t;
            switch (MATRIX_ROTATION & 3) {
            case 1: t = nx; nx = 7 - ny; ny = t; break;
            case 2: nx = 7 - nx; ny = 7 - ny; break;
            case 3: t = nx; nx = ny; ny = 7 - t; break;
            default: break;
            }
            out[ny] |= 0x80 >> nx;
        }
    }
}

void max7219_init(void)
{
    spi_bus_config_t bus = {
        .mosi_io_num = MATRIX_DIN_GPIO,
        .miso_io_num = -1,
        .sclk_io_num = MATRIX_CLK_GPIO,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 64,
    };
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_DISABLED));

    spi_device_interface_config_t dev = {
        .clock_speed_hz = 1 * 1000 * 1000,
        .mode = 0,
        .spics_io_num = MATRIX_CS_GPIO,
        .queue_size = 1,
    };
    ESP_ERROR_CHECK(spi_bus_add_device(SPI2_HOST, &dev, &s_dev));

    write_all(REG_TEST, 0);
    write_all(REG_SCAN_LIMIT, 7);
    write_all(REG_DECODE, 0);
    max7219_set_brightness(MATRIX_BRIGHTNESS);
    static const uint8_t blank[8] = {0};
    max7219_draw(blank);
    write_all(REG_SHUTDOWN, 1);
}

void max7219_draw(const uint8_t frame[8])
{
    uint8_t rows[8];
    orient(frame, rows);
    for (int r = 0; r < 8; r++) {
        write_all(REG_DIGIT0 + r, rows[r]);
    }
}

void max7219_set_brightness(uint8_t level)
{
    if (level > 15) {
        level = 15;
    }
    if (level != s_brightness) {
        s_brightness = level;
        write_all(REG_INTENSITY, level);
    }
}
