/* Dumps the engine's version, structure and biome tables as JSON.
 * Compiled once per edition; the two forks' enums do not agree, so these
 * tables are generated rather than hand-written. */
#include "generator.h"
#include "finders.h"
#include "util.h"
#include <stdio.h>
#include <string.h>

/* The Bedrock fork's biome2str never names some ordinary 1.18+ biomes (grove,
 * snowy_slopes, jagged_peaks). Its enum does define them, so fall back to that.
 * NAMED() takes the id from the fork's own header -- no numbers written here,
 * and a fork missing one of these fails to compile rather than failing quietly. */
#define NAMED(b) { b, #b }
static const struct { int id; const char *name; } kFallback[] = {
    NAMED(meadow), NAMED(grove), NAMED(snowy_slopes), NAMED(jagged_peaks),
    NAMED(frozen_peaks), NAMED(stony_peaks), NAMED(deep_dark),
    NAMED(mangrove_swamp), NAMED(cherry_grove),
    NAMED(dripstone_caves), NAMED(lush_caves),
};

static const char *fallbackName(int id)
{
    for (size_t i = 0; i < sizeof(kFallback) / sizeof(*kFallback); i++)
        if (kFallback[i].id == id) return kFallback[i].name;
    return NULL;
}

int main(int argc, char **argv)
{
    const char *edition = argc > 1 ? argv[1] : "unknown";
    unsigned char col[256][3];
    initBiomeColors(col);

    printf("{\n  \"edition\": \"%s\",\n", edition);
    printf("  \"newest\": %d,\n", MC_NEWEST);

    printf("  \"versions\": [");
    int first = 1;
    for (int mc = MC_UNDEF + 1; mc <= MC_NEWEST; mc++)
    {
        const char *s = mc2str(mc);
        if (!s || !*s) continue;
        printf("%s\n    {\"id\": %d, \"name\": \"%s\"}", first ? "" : ",", mc, s);
        first = 0;
    }
    printf("\n  ],\n");

    printf("  \"structures\": [");
    first = 1;
    for (int st = 0; st < FEATURE_NUM; st++)
    {
        const char *s = struct2str(st);
        if (!s || !*s) continue;
        StructureConfig sc;
        int ok = getStructureConfig(st, MC_NEWEST, &sc);
        printf("%s\n    {\"id\": %d, \"name\": \"%s\", \"availableInNewest\": %s",
               first ? "" : ",", st, s, ok ? "true" : "false");
        if (ok)
            printf(", \"dim\": %d, \"regionSize\": %d, \"salt\": %d",
                   (int)sc.dim, (int)sc.regionSize, (int)sc.salt);
        printf("}");
        first = 0;
    }
    printf("\n  ],\n");

    /* biome2str is version-gated and returns NULL for ids the newest version
     * does not name -- including ordinary ones like grove and jagged_peaks on
     * Bedrock. genBiomes still emits them, so anything missing here renders as
     * a black hole in the map. Take the name from whichever version knows it. */
    printf("  \"biomes\": [");
    first = 1;
    for (int id = 0; id < 256; id++)
    {
        const char *s = NULL;
        for (int mc = MC_NEWEST; mc > MC_UNDEF && !s; mc--)
        {
            const char *n = biome2str(mc, id);
            if (n && *n) s = n;
        }
        if (!s) s = fallbackName(id);
        if (!s) continue;
        printf("%s\n    {\"id\": %d, \"name\": \"%s\", \"color\": [%d, %d, %d]}",
               first ? "" : ",", id, s, col[id][0], col[id][1], col[id][2]);
        first = 0;
    }
    printf("\n  ]\n}\n");
    return 0;
}
