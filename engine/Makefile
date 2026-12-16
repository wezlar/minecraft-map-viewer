# Builds the two worldgen engines. Each edition is a separate fork of cubiomes
# with incompatible enum values, so everything is built twice and kept apart.

EDITIONS      := java bedrock
# Sources live in subdirectories too (features/, loot/), so recurse.
JAVA_SRC      := $(shell find vendor/java -name '*.c' -not -name 'tests.c' -not -path '*/.git/*')
BEDROCK_SRC   := $(shell find vendor/bedrock -name '*.c' -not -name 'tests.c' -not -path '*/.git/*')

BUILD         := build
GEN           := ../app/src/engine/gen
WASM_OUT      := ../app/src/engine/wasm

CFLAGS        := -O3 -w -DNDEBUG

# Exported to JS. Keep in sync with shim.c.
EXPORTS       := _mmv_init,_mmv_biomes,_mmv_heights,_mmv_structures,_mmv_spawn,\
_mmv_stronghold,_mmv_alloc,_mmv_free,_malloc,_free
EMFLAGS       := -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,worker \
                 -s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=32MB \
                 -s EXPORTED_FUNCTIONS='$(EXPORTS)' \
                 -s EXPORTED_RUNTIME_METHODS='["HEAPU8","HEAP32","HEAPF32","HEAPU32"]'

.PHONY: all check tables wasm probe clean
all: tables wasm

# --- prerequisite check -------------------------------------------------------
check:
	@ok=1; \
	for t in git make cc node npm; do \
	  if command -v $$t >/dev/null 2>&1; then echo "  ok      $$t"; \
	  else echo "  MISSING $$t"; ok=0; fi; \
	done; \
	if command -v emcc >/dev/null 2>&1; then echo "  ok      emcc  ($$(emcc --version 2>/dev/null | head -1))"; \
	else echo "  MISSING emcc    -> brew install emscripten"; ok=0; fi; \
	echo; \
	if [ $$ok -eq 1 ]; then echo "All prerequisites present."; \
	else echo "Install the items marked MISSING above, then re-run: make -C engine check"; exit 1; fi

# --- native introspection: generates the version/structure/biome tables -------
tables: $(GEN)/java.json $(GEN)/bedrock.json

$(BUILD)/introspect-java: introspect.c $(JAVA_SRC) | $(BUILD)
	$(CC) $(CFLAGS) -DEDITION_JAVA -Ivendor/java -Ivendor/java/loot -Ivendor/java/loot/cjson $^ -lm -o $@

$(BUILD)/introspect-bedrock: introspect.c $(BEDROCK_SRC) | $(BUILD)
	$(CC) $(CFLAGS) -DEDITION_BEDROCK -Ivendor/bedrock $^ -lm -o $@

$(GEN)/%.json: $(BUILD)/introspect-% | $(GEN)
	./$< $* > $@
	@echo "  generated $@ ($$(wc -c < $@) bytes)"

# --- native probe: ground-truth a seed without a browser ---------------------
probe: $(BUILD)/probe-java $(BUILD)/probe-bedrock

$(BUILD)/probe-java: probe.c shim.c $(JAVA_SRC) | $(BUILD)
	$(CC) $(CFLAGS) -DEDITION_JAVA -Ivendor/java -Ivendor/java/loot -Ivendor/java/loot/cjson $^ -lm -o $@

$(BUILD)/probe-bedrock: probe.c shim.c $(BEDROCK_SRC) | $(BUILD)
	$(CC) $(CFLAGS) -DEDITION_BEDROCK -Ivendor/bedrock $^ -lm -o $@

# --- wasm ---------------------------------------------------------------------
wasm: $(WASM_OUT)/java.mjs $(WASM_OUT)/bedrock.mjs

$(WASM_OUT)/java.mjs: shim.c $(JAVA_SRC) | $(WASM_OUT)
	emcc $(CFLAGS) -Ivendor/java $(EMFLAGS) $^ -o $@

$(WASM_OUT)/bedrock.mjs: shim.c $(BEDROCK_SRC) | $(WASM_OUT)
	emcc $(CFLAGS) -Ivendor/bedrock $(EMFLAGS) $^ -o $@

$(BUILD) $(GEN) $(WASM_OUT):
	mkdir -p $@

clean:
	rm -rf $(BUILD) $(GEN) $(WASM_OUT)
