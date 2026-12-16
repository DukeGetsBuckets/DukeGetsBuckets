# Question bank format (for dataset authors)

Write ONE file: a JSON object with a "prompts" array. Each prompt:

{
  "id": "geo-africa-countries",          // kebab-case, unique, prefixed with your domain code
  "q": "Name a country in Africa",       // sentence case, no trailing punctuation, ≤ 60 chars
  "cat": "Geography",                     // display category
  "people": false,                        // true if answers are people (surname auto-accepted)
  "answers": [
    ["Nigeria"],
    ["Egypt"],
    ["Democratic Republic of the Congo", "DRC", "DR Congo", "Congo-Kinshasa", "Zaire"],
    ...
  ]
}

Rules:
1. Each answer is an array: canonical display name first, then accepted aliases
   (abbreviations, common alternate names, nicknames, with/without "The").
   Don't add misspellings - the game handles typos with fuzzy matching.
2. ORDER MATTERS: list answers from MOST commonly guessed to LEAST. The first answers
   are what most people would type; the tail is obscure. This order seeds rarity scoring.
3. CLOSED sets (countries, states, teams, elements, Pixar films...) must be COMPLETE and
   ACCURATE. Every valid answer must be present, nothing invalid included.
4. OPEN sets ("Name a fruit", "Name a dog breed") need a broad list - at least 60
   entries where possible, so that a reasonable answer is never rejected.
5. Minimum 8 answers per prompt. Prefer prompts with 15+ valid answers - rarity is
   the fun.
6. ACCURACY IS EVERYTHING. Only include prompts whose answer set you are certain of.
   Avoid anything time-sensitive (current rosters, current champions, "current"
   anything, living-record holders) unless phrased with a fixed cutoff that you know
   ("...before 2020"). Facts only; no opinions ("best", "greatest").
7. No answer may appear twice in a prompt, and no alias may be shared by two answers
   in the same prompt.
8. Write original prompt wording. Plain, short, "Name a ..." style.
9. Keep aliases short and real: no descriptions in parentheses inside canonical names
   unless needed to disambiguate.
