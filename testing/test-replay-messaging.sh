#! /bin/bash

BASE_URL=$1
set -e -E -o pipefail
source `dirname $0`/common.sh

`dirname $0`/setup-single-group-operation.sh "$BASE_URL"

curl_postj action.php "action=replay.message" | assert_replay_matches '"HELLO"'

run_heat 1 1 4.00 5.00 6.00 7.00

curl_postj action.php "action=replay.message"| assert_replay_matches '"RACE_STARTS 4000 2 50", "REPLAY 4000 2 50", "CANCEL", "START Default_Round1_Heat02"'