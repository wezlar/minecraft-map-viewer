/* Flat C API over cubiomes for WebAssembly.
 *
 * Compiled once per edition against a different fork. The forks' enums do not
 * agree, so callers must pass ids taken from that edition's generated table
 * (see gen/<edition>.json) -- never a hardcoded constant.
 *
 * Seeds arrive as two 32-bit halves; JS BigInt does not survive the boundary
 * without WASM_BIGINT, which costs us older WebView support on Android. */
#include "generator.h"
#include "finders.h"
#include "util.h"
#include <stdlib.h>
#include <string.h>

typedef struct {
    Generator g;
    int mc;
    int dim;
    uint64_t seed;
} World;

static uint64_t join_seed(uint32_t lo, uint32_t hi)
{
    return ((uint64_t)hi << 32) | (uint64_t)lo;
}

World *mmv_init(int mc, int dim, uint32_t seed_lo, uint32_t seed_hi, int largeBiomes)
{
    World *w = (World *)calloc(1, sizeof(World));
    if (!w) return NULL;
    w->mc = mc;
    w->dim = dim;
    w->seed = join_seed(seed_lo, seed_hi);
    setupGenerator(&w->g, mc, largeBiomes ? LARGE_BIOMES : 0);
    applySeed(&w->g, dim, w->seed);
    return w;
}

void mmv_free(World *w) { free(w); }

void *mmv_alloc(int bytes) { return malloc((size_t)bytes); }

/* Biome ids for a w*h grid, row-major, out[x + z*w].
 * scale: 1=block, 4=biome cell, 16/64/256 for zoomed-out tiles. */
int mmv_biomes(World *w, int scale, int x, int z, int y, int width, int height, int *out)
{
    if (!w || !out) return -1;
    Range r = { scale, x, z, width, height, y, 1 };
    /* genBiomes needs scratch space beyond the output grid -- allocCache sizes
     * it correctly. Passing a bare width*height buffer silently fails. */
    int *cache = allocCache(&w->g, r);
    if (!cache) return -1;
    int err = genBiomes(&w->g, cache, r);
    if (!err) memcpy(out, cache, (size_t)width * height * sizeof(int));
    free(cache);
    return err;
}

/* Approximate surface height, fixed 1:4 horizontal scale.
 * This is the cost surface routing runs on -- block-exact terrain is far more
 * expensive and finer than pathfinding needs. */
int mmv_heights(World *w, int x, int z, int width, int height, float *out, int *biomes_out)
{
    if (!w || !out) return -1;
    return mapApproxHeight(out, biomes_out, &w->g, NULL, x, z, width, height);
}

/* Structures of one type whose region origin falls in the block-coord box.
 * Writes [x, z] pairs; returns the count, or -1 if the type has no config for
 * this version (e.g. trial chambers on 1.16). */
int mmv_structures(World *w, int stype, int x0, int z0, int x1, int z1,
                   int *out, int max_count)
{
    if (!w || !out) return -1;

    StructureConfig sc;
    if (!getStructureConfig(stype, w->mc, &sc)) return -1;
    if (sc.dim != w->dim) return 0;

    int span = sc.regionSize * 16;
    int r0x = (x0 < 0 ? x0 - span + 1 : x0) / span;
    int r0z = (z0 < 0 ? z0 - span + 1 : z0) / span;
    int r1x = (x1 < 0 ? x1 - span + 1 : x1) / span;
    int r1z = (z1 < 0 ? z1 - span + 1 : z1) / span;

    int n = 0;
    for (int rz = r0z; rz <= r1z && n < max_count; rz++)
    {
        for (int rx = r0x; rx <= r1x && n < max_count; rx++)
        {
            Pos p;
            if (!getStructurePos(stype, w->mc, w->seed, rx, rz, &p)) continue;
            if (p.x < x0 || p.x > x1 || p.z < z0 || p.z > z1) continue;
            /* getStructurePos only gives the *attempt*; the biome has to allow
             * it or the structure never generates. */
            if (!isViableStructurePos(stype, &w->g, p.x, p.z, 0)) continue;
            out[n * 2] = p.x;
            out[n * 2 + 1] = p.z;
            n++;
        }
    }
    return n;
}

int mmv_spawn(World *w, int *out)
{
    if (!w || !out) return -1;
    Pos p = getSpawn(&w->g);
    out[0] = p.x;
    out[1] = p.z;
    return 1;
}

/* Strongholds spiral out from origin rather than sitting on a region grid, so
 * they need their own iterator. Only the Java fork ships one. */
int mmv_stronghold(World *w, int *out, int max_count)
{
    if (!w || !out) return -1;
#ifdef EDITION_JAVA
    StrongholdIter sh;
    initFirstStronghold(&sh, w->mc, w->seed);
    int n = 0;
    while (n < max_count)
    {
        if (!nextStronghold(&sh, &w->g)) break;
        out[n * 2] = sh.pos.x;
        out[n * 2 + 1] = sh.pos.z;
        n++;
    }
    return n;
#else
    return -2; /* unsupported on this edition; caller falls back to mmv_structures */
#endif
}
