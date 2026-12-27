export const SUPPORTED_LANGUAGES = ["javascript", "python", "java", "cpp"];

export const CODING_CATEGORIES = [
  "Arrays",
  "Strings",
  "Searching",
  "Sorting",
  "Recursion",
  "Linked Lists",
  "Trees",
  "Dynamic Programming",
  "Hashing",
];

const twoSumStarter = {
  javascript: `const fs = require("fs");
const values = fs.readFileSync(0, "utf8").trim().split(/\\s+/).map(Number);
const [n, target] = values;
const nums = values.slice(2, 2 + n);
// Print the two matching indices separated by a space.
console.log("");
`,
  python: `import sys
values = list(map(int, sys.stdin.read().split()))
n, target = values[:2]
nums = values[2:2 + n]
# Print the two matching indices separated by a space.
print("")
`,
  java: `import java.util.*;
public class Main {
  public static void main(String[] args) {
    Scanner in = new Scanner(System.in);
    int n = in.nextInt(), target = in.nextInt();
    int[] nums = new int[n];
    for (int i = 0; i < n; i++) nums[i] = in.nextInt();
    // Print the two matching indices separated by a space.
    System.out.println("");
  }
}
`,
  cpp: `#include <iostream>
#include <vector>
using namespace std;
int main() {
  int n, target;
  cin >> n >> target;
  vector<int> nums(n);
  for (int& value : nums) cin >> value;
  // Print the two matching indices separated by a space.
  cout << "\\n";
}
`,
};

const palindromeStarter = {
  javascript: `const fs = require("fs");
const value = fs.readFileSync(0, "utf8").trim();
// Print true or false.
console.log(false);
`,
  python: `import sys
value = sys.stdin.read().strip()
# Print True or False.
print(False)
`,
  java: `import java.util.*;
public class Main {
  public static void main(String[] args) {
    Scanner in = new Scanner(System.in);
    String value = in.nextLine();
    // Print true or false.
    System.out.println(false);
  }
}
`,
  cpp: `#include <iostream>
#include <string>
using namespace std;
int main() {
  string value;
  getline(cin, value);
  // Print true or false.
  cout << "false\\n";
}
`,
};

const reverseStarter = {
  javascript: `const fs = require("fs");
const value = fs.readFileSync(0, "utf8").replace(/\\r?\\n$/, "");
// Print the input string in reverse.
console.log("");
`,
  python: `import sys
value = sys.stdin.read().rstrip("\\n")
# Print the input string in reverse.
print("")
`,
  java: `import java.util.*;
public class Main {
  public static void main(String[] args) {
    Scanner in = new Scanner(System.in);
    String value = in.nextLine();
    // Print the input string in reverse.
    System.out.println("");
  }
}
`,
  cpp: `#include <iostream>
#include <string>
using namespace std;
int main() {
  string value;
  getline(cin, value);
  // Print the input string in reverse.
  cout << "\\n";
}
`,
};

export const CODING_PROBLEMS = [
  {
    id: "two-sum",
    title: "Two Sum",
    difficulty: "easy",
    category: "Arrays",
    description:
      "Read n and target, followed by n integers. Print the zero-based indices of the two values that sum to target, in ascending order. Exactly one pair exists.",
    constraints: ["2 <= n <= 10000", "-10^9 <= nums[i], target <= 10^9", "Do not use one element twice."],
    examples: [{ input: "4 9\n2 7 11 15", output: "0 1" }],
    starterCode: twoSumStarter,
    sampleTests: [
      { input: "4 9\n2 7 11 15", expected: "0 1" },
      { input: "3 6\n3 2 4", expected: "1 2" },
    ],
    hiddenTests: [
      { input: "4 0\n-3 4 3 90", expected: "0 2" },
      { input: "2 6\n3 3", expected: "0 1" },
    ],
  },
  {
    id: "valid-palindrome",
    title: "Valid Palindrome",
    difficulty: "easy",
    category: "Strings",
    description:
      "Read a line and print true if it is a palindrome after converting letters to lowercase and ignoring non-alphanumeric characters; otherwise print false.",
    constraints: ["1 <= input length <= 100000", "Input contains printable ASCII characters."],
    examples: [{ input: "A man, a plan, a canal: Panama", output: "true" }],
    starterCode: palindromeStarter,
    sampleTests: [
      { input: "A man, a plan, a canal: Panama", expected: "true" },
      { input: "race a car", expected: "false" },
    ],
    hiddenTests: [
      { input: "0P", expected: "false" },
      { input: "Madam, in Eden, I'm Adam", expected: "true" },
    ],
  },
  {
    id: "reverse-string",
    title: "Reverse String",
    difficulty: "easy",
    category: "Strings",
    description: "Read a line and print its characters in reverse order.",
    constraints: ["0 <= input length <= 10000", "Input contains no newline characters."],
    examples: [{ input: "shortlane", output: "enaltrohs" }],
    starterCode: reverseStarter,
    sampleTests: [
      { input: "hello", expected: "olleh" },
      { input: "code", expected: "edoc" },
    ],
    hiddenTests: [
      { input: "Shortlane2027", expected: "7202enaltrohS" },
      { input: "a", expected: "a" },
    ],
  },
];

export function publicProblem(problem, progress = {}) {
  return {
    id: problem.id,
    title: problem.title,
    difficulty: problem.difficulty,
    category: problem.category,
    description: problem.description,
    constraints: problem.constraints,
    examples: problem.examples,
    starterCode: problem.starterCode,
    sampleTests: problem.sampleTests.map((test, index) => ({
      index,
      input: test.input,
      expected: test.expected,
    })),
    hiddenTestCount: problem.hiddenTests.length,
    status: progress.status || "unsolved",
  };
}
