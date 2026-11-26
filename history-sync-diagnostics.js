/* Read-only diagnostics for the field-level edit-history migration.
   This file never writes to Supabase or changes the app's displayed data. */
(function () {
  const PAGE_SIZE = 500;

  async function fetchAll(table, columns, userId, orderFields) {
    const rows = [];

    for (let start = 0; ; start += PAGE_SIZE) {
      let query = supabaseClient
        .from(table)
        .select(columns)
        .eq("user_id", userId);

      for (const field of orderFields) {
        query = query.order(field, { ascending: true });
      }

      const { data, error } = await query.range(
        start,
        start + PAGE_SIZE - 1
      );

      if (error) throw error;

      rows.push(...(data || []));

      if (!data || data.length < PAGE_SIZE) break;
    }

    return rows;
  }

  function sameValue(a, b) {
    return JSON.stringify(
      a === undefined ? null : a
    ) === JSON.stringify(
      b === undefined ? null : b
    );
  }

  function progressKeyFromHistory(entityKey) {
    // The original SQL stored jsonb_build_array(list_key, word)::text,
    // which includes a space after the comma. Parse it instead of string-matching.
    const pair = JSON.parse(entityKey);

    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error(
        "進捗履歴のentity_keyを解析できません: " + entityKey
      );
    }

    return JSON.stringify(pair);
  }

  async function runHistoryReadCheck() {
    if (typeof supabaseClient === "undefined") {
      throw new Error("Supabaseクライアントがありません。");
    }

    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError) throw authError;

    const user = authData && authData.user;

    if (!user) {
      throw new Error("先にアプリへログインしてください。");
    }

    const [
      listRows,
      wordRows,
      progressRows,
      historyRows
    ] = await Promise.all([
      fetchAll(
        "vocab_lists",
        "list_key,name,sort_order",
        user.id,
        ["list_key"]
      ),

      fetchAll(
        "vocab_words",
        "id,list_key,word,meaning,page,example,example_meaning,sort_order",
        user.id,
        ["id"]
      ),

      fetchAll(
        "word_progress",
        "list_key,word,status",
        user.id,
        ["list_key", "word"]
      ),

      fetchAll(
        "vocab_edit_history_latest",
        "entity_type,entity_key,field_name,value,is_deleted,client_edited_at,operation_id",
        user.id,
        ["entity_type", "entity_key", "field_name"]
      )
    ]);

    const reconstructed = {
      list: new Map(),
      word: new Map(),
      progress: new Map()
    };

    const tombstones = {
      list: 0,
      word: 0,
      progress: 0
    };

    for (const event of historyRows) {
      const bucket = reconstructed[event.entity_type];

      if (!bucket) continue;

      const key =
        event.entity_type === "progress"
          ? progressKeyFromHistory(event.entity_key)
          : event.entity_key;

      if (!bucket.has(key)) {
        bucket.set(key, {});
      }

      bucket.get(key)[event.field_name] = event.value;

      if (
        event.is_deleted ||
        event.field_name === "deleted"
      ) {
        tombstones[event.entity_type]++;
      }
    }

    const mismatches = [];
    const missingFields = [];

    const expected = {
      list: listRows.map(row => ({
        key: row.list_key,
        fields: {
          name: row.name,
          sort_order: row.sort_order
        }
      })),

      word: wordRows.map(row => ({
        key: row.id,
        fields: {
          list_key: row.list_key,
          word: row.word,
          meaning: row.meaning,
          page: row.page,
          example: row.example,
          example_meaning: row.example_meaning,
          sort_order: row.sort_order
        }
      })),

      progress: progressRows.map(row => ({
        key: JSON.stringify([
          row.list_key,
          row.word
        ]),
        fields: {
          status: row.status
        }
      }))
    };

    for (const type of ["list", "word", "progress"]) {
      for (const item of expected[type]) {
        const actual = reconstructed[type].get(item.key);

        if (!actual) {
          mismatches.push({
            entity_type: type,
            entity_key: item.key,
            field: "(entity)",
            expected: "exists",
            actual: "missing"
          });

          continue;
        }

        for (const [field, value] of Object.entries(item.fields)) {
          if (!(field in actual)) {
            missingFields.push({
              entity_type: type,
              entity_key: item.key,
              field
            });
          } else if (!sameValue(actual[field], value)) {
            mismatches.push({
              entity_type: type,
              entity_key: item.key,
              field,
              expected: value,
              actual: actual[field]
            });
          }
        }
      }
    }

    const report = {
      read_only: true,

      source_row_counts: {
        lists: listRows.length,
        words: wordRows.length,
        progress: progressRows.length
      },

      reconstructed_entity_counts: {
        lists: reconstructed.list.size,
        words: reconstructed.word.size,
        progress: reconstructed.progress.size
      },

      latest_history_event_count: historyRows.length,

      missing_fields: missingFields.length,
      mismatches: mismatches.length,
      tombstone_events: tombstones,

      result:
        missingFields.length === 0 &&
        mismatches.length === 0
          ? "一致"
          : "不一致",

      samples: {
        missing_fields: missingFields.slice(0, 10),
        mismatches: mismatches.slice(0, 10)
      }
    };

    console.group(
      "単語履歴・読み込み検証（読み取り専用）"
    );

    console.log(report);
    console.table(mismatches.slice(0, 20));

    console.groupEnd();

    window.vocabHistoryReadCheckResult = report;

    return report;
  }

  window.runVocabHistoryReadCheck = runHistoryReadCheck;

  runHistoryReadCheck().catch(error => {
    console.error(
      "単語履歴・読み込み検証に失敗しました",
      error
    );

    window.vocabHistoryReadCheckResult = {
      result: "検証エラー",
      message: error.message
    };
  });
})();
