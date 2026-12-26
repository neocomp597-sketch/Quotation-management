# Running the app on MySQL

The app can store its data in **MySQL 8.0 or newer** (tested on 8.4) or in MongoDB. The address in the environment decides:

| Variable | Database |
|---|---|
| `DATABASE_URL=mysql://user:password@host:3306/name?allowPublicKeyRetrieval=true` | MySQL |
| only `MONGO_URI=mongodb://...` | MongoDB, as before |

Special characters in the password must be URL-encoded (`@` is `%40`, `#` is `%23`, `/` is `%2F`).
`allowPublicKeyRetrieval=true` permits a password login without encryption. Use it only when the app and MySQL share a private network, as two services on one Coolify server do. Over any other network use `?ssl=true` (and `&sslCa=/path/ca.pem` for an own certificate authority).

## How it works

The models, validation, hooks, `populate` and the company/branch filters (`models/plugins/tenantPlugin.js`) are still Mongoose code. This folder replaces what is below Mongoose: instead of talking to a MongoDB server it runs SQL. No MongoDB server is needed. The `mongoose` and `mongodb` packages stay installed because the models and id/error types come from them.

| File | Does |
|---|---|
| `index.js` | connects Mongoose to this driver |
| `client.js` | connection pool, tables, indexes, transactions, automatic expiry |
| `tables.js` | schema to table, document to row |
| `where.js` | MongoDB filter to SQL |
| `match.js`, `expr.js`, `update.js`, `aggregate.js` | exact MongoDB rules for what SQL does not cover |
| `collection.js` | the find / update / insert / delete methods |

## The tables

- One table per model, one real column per plain field; ids are `CHAR(24)`, dates `DATETIME(3)` in UTC.
- Lists and nested objects (quotation lines, addresses, ...) are JSON columns: `SELECT quotationNo, JSON_LENGTH(items) FROM quotations`.
- `_extra` holds what does not fit a column: fields that are not in the model, and values of another type than the model says.
- A new field in a model becomes a new column at the next start. Removed fields keep their column.
- There are no foreign keys: the app has always checked links itself.
- Numbers inside JSON columns are exact to 15 digits; MySQL may round the 16th (seen in GPS positions).
- Indexed text fields hold at most 500 characters.

Unsupported MongoDB features (change streams, `$text`, updates written as pipelines, ...) stop with "MySQL driver: ... is not supported" instead of giving a wrong answer.

## Moving the data

`scripts/migrateMongoToMysql.js` copies everything, reads every record back and compares it. MongoDB is only read.

    SOURCE_MONGO_URI=... TARGET_MYSQL_URL=... node scripts/migrateMongoToMysql.js

Go-live: stop the backend, back up MongoDB, run the script, continue only if it exits with 0 and lists no PROBLEMS, set `DATABASE_URL`, start the backend.
Going back: remove `DATABASE_URL` and restart. **Anything saved in MySQL in the meantime is not in MongoDB.**

The older one-off scripts (`seed*.js`, `scripts/*`) still connect with `MONGO_URI` and do not work on MySQL.

## Tests (throwaway databases only: they are emptied)

    node tests/mysql/compare.js 4000 1     # random operations on MongoDB and MySQL, same answers?
    node tests/mysql/concurrency.js        # many writes at once
    node tests/mysql/fakeData.js           # invented records for every model, then migrate them
    node tests/mysql/compareApi.js         # the whole API on both databases
