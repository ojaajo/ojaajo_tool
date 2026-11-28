// 履歴同期の共通処理
window.VocabHistory = (() => {
  const TABLE = "vocab_edit_history";
  const VIEW = "vocab_edit_history_latest";
  const DEVICE_KEY = "ojaajo.deviceId.v1";

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  async function append(userId, entityType, entityKey, fields, deletedFields = []) {
    const now = new Date().toISOString();
    const rows = [];

    for (const [fieldName, value] of Object.entries(fields || {})) {
      rows.push({
        user_id: userId,
        entity_type: entityType,
        entity_key: entityKey,
        field_name: fieldName,
        value,
        is_deleted: false,
        client_edited_at: now,
        device_id: getDeviceId(),
        operation_id: crypto.randomUUID()
      });
    }

    for (const fieldName of deletedFields) {
      rows.push({
        user_id: userId,
        entity_type: entityType,
        entity_key: entityKey,
        field_name: fieldName,
        value: null,
        is_deleted: true,
        client_edited_at: now,
        device_id: getDeviceId(),
        operation_id: crypto.randomUUID()
      });
    }

    if (!rows.length) return;

    const { error } = await supabaseClient
      .from(TABLE)
      .insert(rows);

    if (error) throw error;
  }

  async function fetchLatest(userId, entityType) {
    const pageSize = 500;
    const rows = [];

    for (let start = 0; ; start += pageSize) {
      let query = supabaseClient
        .from(VIEW)
        .select("entity_type,entity_key,field_name,value,is_deleted,client_edited_at,operation_id")
        .eq("user_id", userId)
        .order("entity_key", { ascending: true })
        .order("field_name", { ascending: true })
        .range(start, start + pageSize - 1);

      if (entityType) {
        query = query.eq("entity_type", entityType);
      }

      const { data, error } = await query;
      if (error) throw error;

      rows.push(...(data || []));
      if (!data || data.length < pageSize) break;
    }

    return rows;
  }

  return {
    append,
    fetchLatest
  };
})();