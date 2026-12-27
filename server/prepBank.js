export const PREP_TOPICS = [
  { key: "aptitude", label: "Aptitude" },
  { key: "reasoning", label: "Logical Reasoning" },
  { key: "verbal", label: "Verbal Ability" },
  { key: "python", label: "Python" },
  { key: "javascript", label: "JavaScript" },
  { key: "sql", label: "SQL" },
  { key: "dbms", label: "DBMS" },
  { key: "os", label: "Operating Systems" },
  { key: "networks", label: "Computer Networks" },
  { key: "mern", label: "MERN Stack" },
];

export const VALID_TOPIC_KEYS = PREP_TOPICS.map((t) => t.key);

export const QUESTION_BANK = [
  // Aptitude
  {
    id: "apt-1",
    topic: "aptitude",
    difficulty: "easy",
    prompt: "A student solves 15 problems in 30 minutes. At the same constant rate, how many problems can be solved in 50 minutes?",
    options: ["20", "25", "30", "35"],
    correctIndex: 1,
    explanation: "Rate is 15 / 30 = 0.5 problems per minute. In 50 minutes, 0.5 × 50 = 25 problems.",
  },
  {
    id: "apt-2",
    topic: "aptitude",
    difficulty: "medium",
    prompt: "An item priced at ₹800 is discounted by 15% and then increased by 10% for tax. What is the final price?",
    options: ["₹748", "₹760", "₹720", "₹792"],
    correctIndex: 0,
    explanation: "After 15% discount: 800 × 0.85 = 680. After 10% tax: 680 × 1.10 = ₹748.",
  },
  // Reasoning
  {
    id: "rea-1",
    topic: "reasoning",
    difficulty: "easy",
    prompt: "What comes next in the sequence: 3, 6, 12, 24, ?",
    options: ["36", "42", "48", "50"],
    correctIndex: 2,
    explanation: "Each term doubles the previous term: 24 × 2 = 48.",
  },
  {
    id: "rea-2",
    topic: "reasoning",
    difficulty: "medium",
    prompt: "All interns attend orientation. Some attendees complete the lab early. Which statement must be true?",
    options: [
      "All interns complete the lab early",
      "Some interns attend orientation",
      "No attendees are interns",
      "Everyone who finishes early is an intern",
    ],
    correctIndex: 1,
    explanation: "If there are interns and all interns attend orientation, then interns are among the attendees.",
  },
  // Verbal
  {
    id: "ver-1",
    topic: "verbal",
    difficulty: "easy",
    prompt: "Choose the sentence that is grammatically correct.",
    options: [
      "Each of the candidates have submitted their form.",
      "Each of the candidates has submitted a form.",
      "Each of the candidate has submitted forms.",
      "Each candidates have submitted a form.",
    ],
    correctIndex: 1,
    explanation: "'Each' is singular and takes the singular verb 'has'.",
  },
  {
    id: "ver-2",
    topic: "verbal",
    difficulty: "medium",
    prompt: "Which word is closest in meaning to 'concise'?",
    options: ["Verbose", "Brief and clear", "Ambiguous", "Repetitive"],
    correctIndex: 1,
    explanation: "'Concise' means giving information clearly and in a few words.",
  },
  // Python
  {
    id: "py-1",
    topic: "python",
    difficulty: "easy",
    prompt: "Which Python data type is immutable?",
    options: ["list", "dict", "set", "tuple"],
    correctIndex: 3,
    explanation: "Tuples cannot be modified in place after creation, unlike lists, dicts, and sets.",
  },
  {
    id: "py-2",
    topic: "python",
    difficulty: "medium",
    prompt: "What does `[x * x for x in range(3)]` evaluate to in Python?",
    options: ["[1, 4, 9]", "[0, 1, 4]", "[0, 1, 4, 9]", "(0, 1, 4)"],
    correctIndex: 1,
    explanation: "`range(3)` yields 0, 1, 2; squaring each produces the list `[0, 1, 4]`.",
  },
  // JavaScript
  {
    id: "js-1",
    topic: "javascript",
    difficulty: "easy",
    prompt: "What is the result of `'5' === 5` in JavaScript?",
    options: ["true", "false", "undefined", "TypeError"],
    correctIndex: 1,
    explanation: "Strict equality (`===`) checks both value and type; string `'5'` is not number `5`.",
  },
  {
    id: "js-2",
    topic: "javascript",
    difficulty: "medium",
    prompt: "Which method creates a new array containing only elements that pass a predicate test?",
    options: ["forEach", "map", "filter", "reduce"],
    correctIndex: 2,
    explanation: "`Array.prototype.filter` returns a new array with elements for which the callback returns truthy.",
  },
  // SQL
  {
    id: "sql-1",
    topic: "sql",
    difficulty: "easy",
    prompt: "Which SQL clause filters grouped aggregate results after `GROUP BY`?",
    options: ["WHERE", "HAVING", "ORDER BY", "DISTINCT"],
    correctIndex: 1,
    explanation: "`WHERE` filters rows before grouping; `HAVING` filters groups after aggregation.",
  },
  {
    id: "sql-2",
    topic: "sql",
    difficulty: "medium",
    prompt: "What does a `LEFT JOIN` return when a row on the left table has no matching row on the right?",
    options: [
      "The left row is omitted",
      "The left row with NULLs for right-table columns",
      "An error is raised",
      "Duplicate right-table rows",
    ],
    correctIndex: 1,
    explanation: "`LEFT JOIN` preserves every left-table row and fills unmatched right-table columns with NULL.",
  },
  // DBMS
  {
    id: "dbms-1",
    topic: "dbms",
    difficulty: "easy",
    prompt: "Which ACID property ensures a committed transaction survives a power failure?",
    options: ["Atomicity", "Consistency", "Isolation", "Durability"],
    correctIndex: 3,
    explanation: "Durability guarantees committed changes are persisted even after crashes or restarts.",
  },
  {
    id: "dbms-2",
    topic: "dbms",
    difficulty: "medium",
    prompt: "Which normal form primarily removes transitive dependencies on the primary key?",
    options: ["1NF", "2NF", "3NF", "UNF"],
    correctIndex: 2,
    explanation: "Third Normal Form (3NF) ensures non-key attributes depend only on the key, not on other non-key attributes.",
  },
  // OS
  {
    id: "os-1",
    topic: "os",
    difficulty: "easy",
    prompt: "Which condition is NOT one of the four Coffman conditions for deadlock?",
    options: ["Mutual exclusion", "Hold and wait", "Preemption", "Circular wait"],
    correctIndex: 2,
    explanation: "Deadlock requires NO preemption (resources cannot be forcibly taken away).",
  },
  {
    id: "os-2",
    topic: "os",
    difficulty: "medium",
    prompt: "What is the main advantage of virtual memory paging?",
    options: [
      "Eliminates disk drives completely",
      "Allows processes to use non-contiguous physical memory safely",
      "Removes the need for a CPU scheduler",
      "Prevents all cache misses",
    ],
    correctIndex: 1,
    explanation: "Paging maps virtual addresses to non-contiguous physical frames with per-process isolation.",
  },
  // Networks
  {
    id: "net-1",
    topic: "networks",
    difficulty: "easy",
    prompt: "Which HTTP status code indicates a resource was created successfully?",
    options: ["200", "201", "204", "304"],
    correctIndex: 1,
    explanation: "HTTP `201 Created` indicates that the request succeeded and created a new resource.",
  },
  {
    id: "net-2",
    topic: "networks",
    difficulty: "medium",
    prompt: "Which transport protocol guarantees ordered, reliable byte-stream delivery?",
    options: ["UDP", "ICMP", "TCP", "ARP"],
    correctIndex: 2,
    explanation: "TCP uses sequence numbers, acknowledgements, and retransmissions for reliable ordered delivery.",
  },
  // MERN
  {
    id: "mern-1",
    topic: "mern",
    difficulty: "easy",
    prompt: "In Express, what is the purpose of calling `next(err)` inside middleware?",
    options: [
      "Restart the Node process",
      "Skip remaining regular routes and invoke error-handling middleware",
      "Send an automatic 200 response",
      "Close the MongoDB connection",
    ],
    correctIndex: 1,
    explanation: "Passing an argument to `next(err)` forwards control to the 4-argument Express error handler.",
  },
  {
    id: "mern-2",
    topic: "mern",
    difficulty: "medium",
    prompt: "Why should MongoDB queries on multi-account collections always prefix filters with `ownerId`?",
    options: [
      "To convert ObjectIds to strings",
      "To enforce server-side tenant isolation and leverage owner-prefixed indexes",
      "To disable query validation",
      "To allow cross-origin cookie access",
    ],
    correctIndex: 1,
    explanation: "Scoping by authenticated `ownerId` prevents unauthorized cross-account access and matches compound indexes.",
  },
];

export const QUESTION_BY_ID = new Map(QUESTION_BANK.map((q) => [q.id, q]));

export function sanitizeQuestion(q, { revealAnswer = false } = {}) {
  const base = {
    id: q.id,
    topic: q.topic,
    difficulty: q.difficulty,
    prompt: q.prompt,
    options: q.options,
  };
  if (revealAnswer) {
    base.correctIndex = q.correctIndex;
    base.explanation = q.explanation;
  }
  return base;
}
