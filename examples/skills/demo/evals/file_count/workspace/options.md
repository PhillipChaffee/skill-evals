# Where to store a user's settings

- A JSON file in the home directory: easy to edit by hand, and two programs can overwrite each other's changes.
- A SQLite file: safe with two programs, and not readable without a tool.
- Environment variables: nothing to store, and gone when the shell ends.
