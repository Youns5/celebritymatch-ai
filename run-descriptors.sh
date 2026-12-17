#!/bin/bash
cd /home/z/my-project/work/celebritymatch-ai
COUNT=600 MAX_MINUTES=120 node tools/generate-descriptors.mjs >> /home/z/my-project/work/gen-desc.log 2>&1
