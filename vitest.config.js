// Both test files reset the same PostgreSQL test database
// (resetDatabaseForTests drops + re-migrates the public schema), so test
// files must not run in parallel against it.
module.exports = {
  test: {
    fileParallelism: false,
  },
};
