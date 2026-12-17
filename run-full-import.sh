#!/bin/bash
cd /home/z/my-project/work/celebritymatch-ai
PARTS=Q2,Q3,Q4,Q5,Q6,Q7,Q8,Q9 exec node tools/import-sparql-bulk.mjs >> /home/z/my-project/work/import-full.log 2>&1
