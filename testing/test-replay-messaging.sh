#! /bin/bash

BASE_URL=$1
set -e -E -o pipefail
source `dirname $0`/common.sh

`dirname $0`/setup-single-group-operation.sh "$BASE_URL"

curl_postj action.php "action=replay.message" | assert_replay_matches '"HELLO"'

# Heat 1: lane 4 finishes last
run_heat 1 1 4.00 5.00 6.00 7.00

curl_postj action.php "action=replay.message"| assert_replay_matches '"RACE_STARTS 4000 2 50", "REPLAY 7000 2 50", "CANCEL", "START Default_Round1_Heat02"'

# Heat 2: lane 1 finishes last
run_heat 1 2 9.00 5.00 6.00 7.00

curl_postj action.php "action=replay.message"| assert_replay_matches '"RACE_STARTS 4000 2 50", "REPLAY 9000 2 50", "CANCEL", "START Default_Round1_Heat03"'

# Heat 3: lane 3 finishes last
run_heat 1 3 5.00 6.00 10.00 7.00

curl_postj action.php "action=replay.message"| assert_replay_matches '"RACE_STARTS 4000 2 50", "REPLAY 10000 2 50", "CANCEL", "START Default_Round1_Heat04"'