/* Ground-truth CLI. Prints what the engine believes about a seed so it can be
 * checked against a real world.
 *
 *   probe <version> <seed> [radius]
 */
#include "generator.h"
#include "finders.h"
#include "util.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern void *mmv_init(int, int, uint32_t, uint32_t, int);
extern int mmv_structures(void *, int, int, int, int, int, int *, int);
extern int mmv_spawn(void *, int *);
extern int mmv_biomes(void *, int, int, int, int, int, int, int *);

int main(int argc, char **argv)
{
    if (argc < 3)
    {
        fprintf(stderr, "usage: %s <version> <seed> [radius]\n", argv[0]);
        return 2;
    }

    int mc = str2mc(argv[1]);
    if (mc <= 0)
    {
        fprintf(stderr, "unknown version '%s'\n", argv[1]);
        return 2;
    }
    uint64_t seed = (uint64_t)strtoll(argv[2], NULL, 10);
    int radius = argc > 3 ? atoi(argv[3]) : 2000;

    void *w = mmv_init(mc, DIM_OVERWORLD, (uint32_t)(seed & 0xffffffff),
                       (uint32_t)(seed >> 32), 0);

    printf("{\n  \"version\": \"%s\", \"seed\": %lld, \"radius\": %d,\n",
           mc2str(mc), (long long)seed, radius);

    int sp[2];
    mmv_spawn(w, sp);
    printf("  \"spawn\": {\"x\": %d, \"z\": %d},\n", sp[0], sp[1]);

    int b;
    mmv_biomes(w, 1, sp[0], sp[1], 63, 1, 1, &b);
    printf("  \"spawnBiome\": \"%s\",\n", biome2str(mc, b));

    printf("  \"structures\": {");
    int *buf = malloc(sizeof(int) * 2 * 4096);
    int firstType = 1;
    for (int st = 0; st < FEATURE_NUM; st++)
    {
        const char *name = struct2str(st);
        if (!name || !*name) continue;
        int n = mmv_structures(w, st, -radius, -radius, radius, radius, buf, 4096);
        if (n <= 0) continue;
        printf("%s\n    \"%s\": [", firstType ? "" : ",", name);
        for (int i = 0; i < n; i++)
            printf("%s[%d, %d]", i ? ", " : "", buf[i * 2], buf[i * 2 + 1]);
        printf("]");
        firstType = 0;
    }
    printf("\n  }\n}\n");
    free(buf);
    return 0;
}
