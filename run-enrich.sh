#!/bin/bash
# Enrichissement licences (reprise auto) puis génération des descripteurs
cd /home/z/my-project/work/celebritymatch-ai
MAX_MINUTES=25 node tools/enrich-portraits.mjs >> /home/z/my-project/work/enrich.log 2>&1
COUNT=400 MAX_MINUTES=25 node tools/generate-descriptors.mjs >> /home/z/my-project/work/gen-desc.log 2>&1
