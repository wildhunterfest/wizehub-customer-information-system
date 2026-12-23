/******************************************************
 * AUDITSERVICE.JS
 * Pencatatan dan pembacaan audit trail (LOG_AKTIVITAS).
 ******************************************************/

var AUDIT_LOG_RETENTION_LIMIT = 5000;
var _AUDIT_LOG_WRITE_SEQ = 0;

function trimAuditLogsRetention_(force) {
  try {
    var all = readObjects_(DB.LOGS, true);
    var threshold = force ? AUDIT_LOG_RETENTION_LIMIT : (AUDIT_LOG_RETENTION_LIMIT + 100);
    if (all.length <= threshold) return 0;
    var overflow = all.length - AUDIT_LOG_RETENTION_LIMIT;
    var cutRows = all.slice(0, overflow).sort(function(a, b) { return b._row - a._row; });
    var sheet = getSheet_(DB.LOGS);
    cutRows.forEach(function(r) {
      if (r._row) sheet.deleteRow(r._row);
    });
    invalidateSheetCache_(DB.LOGS);
    return cutRows.length;
  } catch (_e) {
    return 0;
  }
}

function logAction_(actor, action, entityType, entityId, description) {
  var actorLabel = clean_(actor) || getFallbackActor_();
  appendObject_(DB.LOGS, {
    LOG_ID: generateId_("LOG"),
    ACTOR: actorLabel,
    ACTION: clean_(action).toUpperCase(),
    ENTITY_TYPE: clean_(entityType).toUpperCase(),
    ENTITY_ID: clean_(entityId),
    DESCRIPTION: clean_(description),
    CREATED_AT: new Date()
  });
  _AUDIT_LOG_WRITE_SEQ++;
  if (_AUDIT_LOG_WRITE_SEQ % 50 === 0) {
    trimAuditLogsRetention_(false);
  }
}

function getFallbackActor_() {
  try {
    var email = Session.getActiveUser().getEmail();
    if (email) return email;
  } catch (e) {}
  return "SYSTEM";
}

function apiGetAuditLogs(sessionToken, filters) {
  requireAuth_(sessionToken, "audit:view");
  filters = filters || {};

  var logs = readObjects_(DB.LOGS);
  var entityType = clean_(filters.entityType).toUpperCase();
  var action = clean_(filters.action).toUpperCase();
  var entityId = clean_(filters.entityId);
  var search = clean_(filters.search).toLowerCase();

  if (entityType) {
    logs = logs.filter(function(l) {
      return clean_(l.ENTITY_TYPE).toUpperCase() === entityType;
    });
  }
  if (action) {
    logs = logs.filter(function(l) {
      return clean_(l.ACTION).toUpperCase() === action;
    });
  }
  if (entityId) {
    logs = logs.filter(function(l) {
      return clean_(l.ENTITY_ID) === entityId;
    });
  }
  if (search) {
    logs = logs.filter(function(l) {
      return clean_(l.ACTOR).toLowerCase().indexOf(search) !== -1 ||
        clean_(l.ENTITY_ID).toLowerCase().indexOf(search) !== -1 ||
        clean_(l.DESCRIPTION).toLowerCase().indexOf(search) !== -1;
    });
  }

  logs.sort(function(a, b) {
    return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
  });

  var page = Math.max(1, parseInt(filters.page, 10) || 1);
  var pageSize = Math.min(100, Math.max(10, parseInt(filters.pageSize, 10) || 25));
  var total = logs.length;
  var start = (page - 1) * pageSize;

  return {
    items: logs.slice(start, start + pageSize).map(toClientObject_),
    total: total,
    page: page,
    pageSize: pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize))
  };
}
