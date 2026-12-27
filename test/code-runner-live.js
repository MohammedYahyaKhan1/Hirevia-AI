import assert from "node:assert/strict";
import { httpCodeRunner } from "../server/codeRunner.js";
import { CODING_PROBLEMS } from "../server/codingProblems.js";

const runner = httpCodeRunner(process.env);
if (!runner.configured) {
  console.log("SKIP: CODE_RUNNER_URL is not configured; no real execution was verified.");
  process.exit(0);
}

const twoSum = CODING_PROBLEMS.find((problem) => problem.id === "two-sum");
const allCases = [
  ...twoSum.sampleTests.map((test) => ({ ...test, hidden: false })),
  ...twoSum.hiddenTests.map((test) => ({ ...test, hidden: true })),
];
const solutions = {
  javascript: `const fs=require("fs");const a=fs.readFileSync(0,"utf8").trim().split(/\\s+/).map(Number);const n=a[0],target=a[1],nums=a.slice(2);const seen=new Map();for(let i=0;i<n;i++){const need=target-nums[i];if(seen.has(need)){console.log(seen.get(need)+" "+i);process.exit(0)}seen.set(nums[i],i)}`,
  python: `import sys
a=list(map(int,sys.stdin.read().split()))
n,target=a[:2]
nums=a[2:]
seen={}
for i,value in enumerate(nums):
    need=target-value
    if need in seen:
        print(seen[need],i)
        break
    seen[value]=i`,
  java: `import java.util.*;
public class Main {
  public static void main(String[] args) {
    Scanner in = new Scanner(System.in);
    int n = in.nextInt(), target = in.nextInt();
    int[] nums = new int[n];
    for (int i = 0; i < n; i++) nums[i] = in.nextInt();
    Map<Integer, Integer> seen = new HashMap<>();
    for (int i = 0; i < n; i++) {
      int need = target - nums[i];
      if (seen.containsKey(need)) {
        System.out.println(seen.get(need) + " " + i);
        return;
      }
      seen.put(nums[i], i);
    }
  }
}`,
  cpp: `#include <iostream>
#include <unordered_map>
#include <vector>
using namespace std;
int main() {
  int n, target;
  cin >> n >> target;
  vector<int> nums(n);
  for (int& value : nums) cin >> value;
  unordered_map<int, int> seen;
  for (int i = 0; i < n; i++) {
    int need = target - nums[i];
    if (seen.count(need)) {
      cout << seen[need] << " " << i << "\\n";
      return 0;
    }
    seen[nums[i]] = i;
  }
}`,
};

async function verify(language, code, testCases, expectedVerdict) {
  const result = await runner.execute({ language, code, testCases });
  assert.equal(result.ok, true, `${language} runner request failed: ${result.error || "unknown error"}`);
  assert.equal(result.verdict, expectedVerdict, `${language} expected ${expectedVerdict}, received ${result.verdict}`);
  return result;
}

try {
  for (const [language, code] of Object.entries(solutions)) {
    const result = await verify(language, code, allCases, "Accepted");
    assert.equal(result.results.length, allCases.length);
    assert.ok(result.results.every((item) => item.passed));
    console.log(`PASS: real ${language} solution passed public and hidden tests.`);
  }

  await verify("javascript", 'const Map = new Map(); console.log("99 99");', twoSum.sampleTests, "Wrong Answer");
  console.log("PASS: incorrect solution containing an old marker was rejected.");
  await verify("javascript", "const = ;", [twoSum.sampleTests[0]], "Compilation Error");
  console.log("PASS: syntax error was reported.");
  await verify("javascript", 'throw new Error("expected runtime test");', [twoSum.sampleTests[0]], "Runtime Error");
  console.log("PASS: runtime error was reported.");
  await verify("javascript", "while (true) {}", [twoSum.sampleTests[0]], "Time Limit Exceeded");
  console.log("PASS: infinite loop was stopped by the configured limit.");

  const publicOnly = `const fs=require("fs");const a=fs.readFileSync(0,"utf8").trim().split(/\\s+/).map(Number);const n=a[0],target=a[1];if(n===4&&target===9)console.log("0 1");else if(n===3&&target===6)console.log("1 2");else console.log("99 99")`;
  await verify("javascript", publicOnly, allCases, "Wrong Answer");
  console.log("PASS: a public-tests-only solution failed hidden tests.");
  console.log("All live Judge0 checks passed. These results came from real provider responses.");
} catch (error) {
  console.error(`Live Judge0 checks failed: ${error.message}`);
  process.exitCode = 1;
}
