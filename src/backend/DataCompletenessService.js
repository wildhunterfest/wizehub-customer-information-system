/******************************************************
 * DATACOMPLETENESSSERVICE.JS
 * Evaluasi kelengkapan & validitas data pelanggan/interkoneksi,
 * sinkronisasi DATA_ISSUES, Needs Review, & validasi berkala.
 ******************************************************/

function evaluateCustomerCompleteness_(customer, customerConns, allConnections, maps, rules, settingsMap, existingOpenIssues) {
  var issues = [];
  var isDraft = clean_(customer.CUSTOMER_STATUS).toLowerCase() === "draft";

  var fieldEval = validateCustomerPayload_(customer, isDraft, rules);
  fieldEval.fieldErrors.forEach(function(err) {
    issues.push({
      connectionId: "",
      field: err.field,
      message: err.message,
      type: err.category === "INVALID" ? "INVALID_DATA" : "MISSING_DATA",
      category: err.category,
      severity: err.severity || "Medium"
    });
  });

  var isLocalLoop = clean_(customer.CUSTOMER_TYPE).toLowerCase() === "local loop";
  if (isLocalLoop && (!customerConns || customerConns.length === 0)) {
    issues.push({
      connectionId: "",
      field: "INTERCONNECTION",
      message: "Pelanggan Local Loop belum memiliki data interkoneksi.",
      type: "MISSING_DATA",
      category: "MISSING",
      severity: "High"
    });
  } else if (customerConns && customerConns.length > 0) {
    customerConns.forEach(function(c) {
      var connEval = evaluateInterconnection_(c, maps, allConnections, settingsMap, c.INTERCONNECTION_ID);
      connEval.issues.forEach(function(ci) {
        issues.push({
          connectionId: clean_(c.INTERCONNECTION_ID),
          field: ci.field,
          message: ci.message,
          type: ci.category === "INVALID" ? "INVALID_REFERENCE" : "MISSING_DATA",
          category: ci.category,
          severity: ci.severity || "High"
        });
      });
    });
  }

  // Preserve open manual NEEDS_REVIEW issues unless explicitly resolved by Admin.
  var manualNeedsReview = (existingOpenIssues || []).filter(function(i) {
    return clean_(i.ISSUE_TYPE).toUpperCase() === "NEEDS_REVIEW" &&
      clean_(i.ISSUE_STATUS) !== "Resolved";
  });

  var hasInvalid = issues.some(function(i) { return i.category === "INVALID"; });
  var hasMissing = issues.some(function(i) { return i.category === "MISSING"; });

  var status = "Complete";
  if (hasInvalid) {
    status = "Invalid";
  } else if (isDraft || hasMissing) {
    status = "Incomplete";
  } else if (manualNeedsReview.length > 0) {
    status = "Needs Review";
  }

  return {
    status: status,
    issues: issues,
    manualNeedsReviewCount: manualNeedsReview.length
  };
}

function validateCustomer_(customerId) {
  var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
  if (!customer || isTrue_(customer.IS_DELETED)) return null;

  var allConnections = readObjects_(DB.CONNECTIONS).filter(function(x) { return !isTrue_(x.IS_DELETED); });
  var custConns = allConnections.filter(function(x) { return clean_(x.CUSTOMER_ID) === clean_(customerId); });
  var maps = buildMasterMaps_();
  var rules = getActiveValidationRules_();
  var settingsMap = getSettingsMap_();
  var allIssues = readObjects_(DB.ISSUES);
  var openCustIssues = allIssues.filter(function(x) {
    return clean_(x.CUSTOMER_ID) === clean_(customerId) && clean_(x.ISSUE_STATUS) !== "Resolved";
  });

  var evaluation = evaluateCustomerCompleteness_(
    customer, custConns, allConnections, maps, rules, settingsMap, openCustIssues
  );

  syncCustomerIssuesBatch_(
    customer,
    evaluation.issues,
    openCustIssues,
    readObjects_(DB.NOTIFICATIONS),
    allIssues
  );

  if (clean_(customer.COMPLETENESS_STATUS) !== evaluation.status) {
    customer.COMPLETENESS_STATUS = evaluation.status;
    writeObject_(DB.CUSTOMERS, customer._row, customer);
  }

  return {
    customerId: customerId,
    status: evaluation.status,
    issueCount: evaluation.issues.length + evaluation.manualNeedsReviewCount,
    issues: evaluation.issues
  };
}

function syncCustomerIssuesBatch_(customer, desiredIssues, openCustIssues, allNotifications, allIssues) {
  var customerId = clean_(customer.CUSTOMER_ID);
  var desiredKeys = {};
  desiredIssues.forEach(function(item) {
    desiredKeys[item.connectionId + "|" + item.field] = item;
  });

  var existingMap = {};
  var toUpdate = [];
  var now = new Date();

  openCustIssues.forEach(function(issue) {
    var iType = clean_(issue.ISSUE_TYPE).toUpperCase();
    // Manual NEEDS_REVIEW issues are resolved explicitly via Data Quality review.
    if (iType === "NEEDS_REVIEW") return;

    var key = clean_(issue.INTERCONNECTION_ID) + "|" + clean_(issue.FIELD_NAME);
    if (!desiredKeys[key]) {
      issue.ISSUE_STATUS = "Resolved";
      issue.RESOLVED_AT = now;
      toUpdate.push(issue);
    } else {
      existingMap[key] = issue;
      var desired = desiredKeys[key];
      if (clean_(issue.ISSUE_DESCRIPTION) !== desired.message || clean_(issue.ISSUE_TYPE) !== desired.type) {
        issue.ISSUE_DESCRIPTION = desired.message;
        issue.ISSUE_TYPE = desired.type;
        issue.SEVERITY = desired.severity || "Medium";
        toUpdate.push(issue);
      }
    }
  });

  if (toUpdate.length > 0) {
    writeObjectsBatch_(DB.ISSUES, toUpdate);
  }

  var unreadByIssue = {};
  (allNotifications || []).forEach(function(n) {
    if (!isTrue_(n.IS_READ) && clean_(n.RELATED_ISSUE_ID)) {
      unreadByIssue[clean_(n.RELATED_ISSUE_ID)] = true;
    }
  });

  var newIssues = [];
  var newNotifications = [];
  var assignee = clean_(customer.ASSIGNED_STAFF) || "ADMIN";

  desiredIssues.forEach(function(item) {
    var key = item.connectionId + "|" + item.field;
    if (existingMap[key]) return;

    var issueId = generateId_("ISS");
    newIssues.push({
      ISSUE_ID: issueId,
      CUSTOMER_ID: customerId,
      INTERCONNECTION_ID: item.connectionId,
      ISSUE_TYPE: item.type,
      FIELD_NAME: item.field,
      ISSUE_DESCRIPTION: item.message,
      SEVERITY: item.severity || "Medium",
      ISSUE_STATUS: "Open",
      ASSIGNED_TO: assignee,
      DETECTED_AT: now,
      RESOLVED_AT: ""
    });

    var title = item.category === "INVALID"
      ? "Data Tidak Valid: " + clean_(customer.CUSTOMER_NAME)
      : "Data Belum Lengkap: " + clean_(customer.CUSTOMER_NAME);

    if (!unreadByIssue[issueId]) {
      newNotifications.push({
        NOTIFICATION_ID: generateId_("NOT"),
        USER_ID: "ADMIN",
        RELATED_ISSUE_ID: issueId,
        TITLE: title,
        MESSAGE: item.message,
        TARGET_RECORD_ID: customerId,
        IS_READ: false,
        CREATED_AT: now
      });
    }
  });

  if (newIssues.length > 0) appendObjectsBatch_(DB.ISSUES, newIssues);
  if (newNotifications.length > 0) {
    appendObjectsBatch_(DB.NOTIFICATIONS, newNotifications);
    if (typeof trimNotificationsRetention_ === "function") trimNotificationsRetention_(false);
  }
}

function runPeriodicValidationInternal_(actor, options) {
  return withLock_(function() {
    return runBatchValidationNoLock_(actor, options);
  });
}

function runBatchValidationNoLock_(actor, options) {
  options = options || {};
  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var allConns = readObjects_(DB.CONNECTIONS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var allIssues = readObjects_(DB.ISSUES);
  var allNotifs = options.skipNotifications ? [] : readObjects_(DB.NOTIFICATIONS);
  var maps = buildMasterMaps_();
  var rules = getActiveValidationRules_();
  var settingsMap = getSettingsMap_();

  var connsByCustomer = {};
  allConns.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    if (!connsByCustomer[cid]) connsByCustomer[cid] = [];
    connsByCustomer[cid].push(c);
  });

  var openIssuesByCustomer = {};
  allIssues.forEach(function(i) {
    if (clean_(i.ISSUE_STATUS) === "Resolved") return;
    var cid = clean_(i.CUSTOMER_ID);
    if (!openIssuesByCustomer[cid]) openIssuesByCustomer[cid] = [];
    openIssuesByCustomer[cid].push(i);
  });

  var unreadByTargetMsg = {};
  allNotifs.forEach(function(n) {
    if (!isTrue_(n.IS_READ)) {
      unreadByTargetMsg[clean_(n.TARGET_RECORD_ID) + "|" + clean_(n.MESSAGE)] = true;
    }
  });

  var customerUpdates = [];
  var issueUpdates = [];
  var newIssues = [];
  var newNotifications = [];
  var now = new Date();
  var summary = { checked: customers.length, complete: 0, incomplete: 0, invalid: 0, needsReview: 0, newIssues: 0, resolvedIssues: 0 };

  customers.forEach(function(cust) {
    var cid = clean_(cust.CUSTOMER_ID);
    var openCustIssues = openIssuesByCustomer[cid] || [];
    var evalRes = evaluateCustomerCompleteness_(
      cust,
      connsByCustomer[cid] || [],
      allConns,
      maps,
      rules,
      settingsMap,
      openCustIssues
    );

    if (evalRes.status === "Complete") summary.complete++;
    else if (evalRes.status === "Invalid") summary.invalid++;
    else if (evalRes.status === "Needs Review") summary.needsReview++;
    else summary.incomplete++;

    if (clean_(cust.COMPLETENESS_STATUS) !== evalRes.status) {
      cust.COMPLETENESS_STATUS = evalRes.status;
      customerUpdates.push(cust);
    }

    var desiredKeys = {};
    evalRes.issues.forEach(function(d) { desiredKeys[d.connectionId + "|" + d.field] = d; });
    var existingMap = {};

    openCustIssues.forEach(function(issue) {
      if (clean_(issue.ISSUE_TYPE).toUpperCase() === "NEEDS_REVIEW") return;
      var key = clean_(issue.INTERCONNECTION_ID) + "|" + clean_(issue.FIELD_NAME);
      if (!desiredKeys[key]) {
        issue.ISSUE_STATUS = "Resolved";
        issue.RESOLVED_AT = now;
        issueUpdates.push(issue);
        summary.resolvedIssues++;
      } else {
        existingMap[key] = issue;
      }
    });

    evalRes.issues.forEach(function(d) {
      var key = d.connectionId + "|" + d.field;
      if (existingMap[key]) return;
      var issueId = generateId_("ISS");
      newIssues.push({
        ISSUE_ID: issueId,
        CUSTOMER_ID: cid,
        INTERCONNECTION_ID: d.connectionId,
        ISSUE_TYPE: d.type,
        FIELD_NAME: d.field,
        ISSUE_DESCRIPTION: d.message,
        SEVERITY: d.severity || "Medium",
        ISSUE_STATUS: "Open",
        ASSIGNED_TO: clean_(cust.ASSIGNED_STAFF) || "ADMIN",
        DETECTED_AT: now,
        RESOLVED_AT: ""
      });
      summary.newIssues++;

      if (!options.skipNotifications) {
        var dedupKey = cid + "|" + d.message;
        if (!unreadByTargetMsg[dedupKey]) {
          unreadByTargetMsg[dedupKey] = true;
          newNotifications.push({
            NOTIFICATION_ID: generateId_("NOT"),
            USER_ID: "ADMIN",
            RELATED_ISSUE_ID: issueId,
            TITLE: (d.category === "INVALID" ? "Validasi Gagal: " : "Data Tidak Lengkap: ") + clean_(cust.CUSTOMER_NAME),
            MESSAGE: d.message,
            TARGET_RECORD_ID: cid,
            IS_READ: false,
            CREATED_AT: now
          });
        }
      }
    });
  });

  if (customerUpdates.length > 0) writeObjectsBatch_(DB.CUSTOMERS, customerUpdates);
  if (issueUpdates.length > 0) writeObjectsBatch_(DB.ISSUES, issueUpdates);
  if (newIssues.length > 0) appendObjectsBatch_(DB.ISSUES, newIssues);
  if (newNotifications.length > 0) {
    appendObjectsBatch_(DB.NOTIFICATIONS, newNotifications);
    if (typeof trimNotificationsRetention_ === "function") trimNotificationsRetention_(false);
  }

  upsertSetting_("LAST_PERIODIC_VALIDATION_AT", now.toISOString(), actor || "SYSTEM");
  logAction_(actor || "SYSTEM", "VALIDATE_ALL", "DATA_QUALITY", "BATCH",
    "Validasi berkala: " + summary.checked + " pelanggan (Complete=" + summary.complete +
    ", Incomplete=" + summary.incomplete + ", Invalid=" + summary.invalid + ", New Issues=" + summary.newIssues + ")");

  return Object.assign({ success: true }, summary);
}

function apiValidateAllCustomers(sessionToken) {
  var auth = requireAuth_(sessionToken, "issue:manage");
  return runPeriodicValidationInternal_(auth.actor);
}

function apiGetDataIssues(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "issue:view");
  filters = filters || {};

  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var custMap = {};
  customers.forEach(function(c) {
    if (canUserAccessCustomer_(auth, c)) custMap[clean_(c.CUSTOMER_ID)] = c;
  });

  var conns = readObjects_(DB.CONNECTIONS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var connMap = {};
  conns.forEach(function(c) { connMap[clean_(c.INTERCONNECTION_ID)] = c; });

  var dcMap = {};
  readObjects_(DB.DC).forEach(function(d) { dcMap[clean_(d.DC_ID)] = d; });

  var issues = readObjects_(DB.ISSUES).filter(function(i) {
    return !!custMap[clean_(i.CUSTOMER_ID)];
  });

  var enriched = issues.map(function(i) {
    var copy = toClientObject_(i);
    var cust = custMap[clean_(i.CUSTOMER_ID)];
    var conn = connMap[clean_(i.INTERCONNECTION_ID)];
    var dc = conn ? dcMap[clean_(conn.DATA_CENTER_ID)] : null;
    copy.CUSTOMER_NAME = cust ? clean_(cust.CUSTOMER_NAME) : "";
    copy.CUSTOMER_TYPE = cust ? clean_(cust.CUSTOMER_TYPE) : "";
    copy.COMPLETENESS_STATUS = cust ? clean_(cust.COMPLETENESS_STATUS) : "";
    copy.DATA_CENTER_ID = conn ? clean_(conn.DATA_CENTER_ID) : "";
    copy.DC_CODE = dc ? clean_(dc.DC_CODE) : "";
    return copy;
  });

  if (clean_(filters.status) && clean_(filters.status) !== "ALL") {
    enriched = enriched.filter(function(i) { return clean_(i.ISSUE_STATUS) === clean_(filters.status); });
  } else if (!clean_(filters.status)) {
    enriched = enriched.filter(function(i) { return clean_(i.ISSUE_STATUS) !== "Resolved"; });
  }

  if (clean_(filters.category)) {
    var cat = clean_(filters.category).toUpperCase();
    if (cat === "INCOMPLETE") {
      enriched = enriched.filter(function(i) { return clean_(i.ISSUE_TYPE) === "MISSING_DATA"; });
    } else if (cat === "INVALID") {
      enriched = enriched.filter(function(i) {
        return clean_(i.ISSUE_TYPE) === "INVALID_DATA" || clean_(i.ISSUE_TYPE) === "INVALID_REFERENCE";
      });
    } else if (cat === "NEEDS_REVIEW") {
      enriched = enriched.filter(function(i) {
        return clean_(i.ISSUE_TYPE) === "NEEDS_REVIEW" || clean_(i.COMPLETENESS_STATUS) === "Needs Review";
      });
    } else {
      enriched = enriched.filter(function(i) { return clean_(i.ISSUE_TYPE).toUpperCase() === cat; });
    }
  }

  if (clean_(filters.customerId)) {
    enriched = enriched.filter(function(i) { return clean_(i.CUSTOMER_ID) === clean_(filters.customerId); });
  }
  if (clean_(filters.dataCenterId)) {
    enriched = enriched.filter(function(i) { return clean_(i.DATA_CENTER_ID) === clean_(filters.dataCenterId); });
  }
  if (clean_(filters.severity)) {
    enriched = enriched.filter(function(i) { return clean_(i.SEVERITY) === clean_(filters.severity); });
  }
  if (clean_(filters.assignedTo)) {
    enriched = enriched.filter(function(i) {
      return clean_(i.ASSIGNED_TO).toLowerCase().indexOf(clean_(filters.assignedTo).toLowerCase()) !== -1;
    });
  }
  if (clean_(filters.search)) {
    var q = clean_(filters.search).toLowerCase();
    enriched = enriched.filter(function(i) {
      return clean_(i.CUSTOMER_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(i.ISSUE_DESCRIPTION).toLowerCase().indexOf(q) !== -1 ||
        clean_(i.FIELD_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(i.ISSUE_ID).toLowerCase().indexOf(q) !== -1;
    });
  }

  enriched.sort(function(a, b) {
    return new Date(b.DETECTED_AT || 0).getTime() - new Date(a.DETECTED_AT || 0).getTime();
  });

  return enriched;
}

function apiFlagCustomerNeedsReview(sessionToken, customerId, reason) {
  var auth = requireAuth_(sessionToken, "issue:manage");
  return withLock_(function() {
    var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan tidak ditemukan.");
    var desc = clean_(reason) || "Ditandai perlu pemeriksaan manual oleh Admin.";

    var issueId = generateId_("ISS");
    appendObject_(DB.ISSUES, {
      ISSUE_ID: issueId,
      CUSTOMER_ID: customerId,
      INTERCONNECTION_ID: "",
      ISSUE_TYPE: "NEEDS_REVIEW",
      FIELD_NAME: "MANUAL_REVIEW",
      ISSUE_DESCRIPTION: desc,
      SEVERITY: "Medium",
      ISSUE_STATUS: "Open",
      ASSIGNED_TO: clean_(cust.ASSIGNED_STAFF) || auth.actor,
      DETECTED_AT: new Date(),
      RESOLVED_AT: ""
    });

    validateCustomer_(customerId);
    logAction_(auth.actor, "FLAG_REVIEW", "CUSTOMER", customerId, desc);
    return { success: true, issueId: issueId, message: "Pelanggan ditandai Needs Review." };
  });
}

function apiResolveIssue(sessionToken, issueId, resolutionNote) {
  var auth = requireAuth_(sessionToken, "issue:manage");
  return withLock_(function() {
    var issue = findById_(DB.ISSUES, "ISSUE_ID", issueId);
    if (!issue) throw new Error("Issue tidak ditemukan.");

    if (clean_(issue.ISSUE_TYPE).toUpperCase() === "NEEDS_REVIEW") {
      issue.ISSUE_STATUS = "Resolved";
      issue.RESOLVED_AT = new Date();
      writeObject_(DB.ISSUES, issue._row, issue);
      validateCustomer_(issue.CUSTOMER_ID);
      logAction_(auth.actor, "RESOLVE", "DATA_ISSUE", issueId, clean_(resolutionNote) || "Manual review disetujui/diselesaikan.");
      return { success: true, resolved: true, message: "Issue Needs Review berhasil diselesaikan." };
    }

    // For automated validation issues, re-run completeness check to confirm data is truly fixed.
    var res = validateCustomer_(issue.CUSTOMER_ID);
    var stillOpen = findById_(DB.ISSUES, "ISSUE_ID", issueId);
    if (stillOpen && clean_(stillOpen.ISSUE_STATUS) !== "Resolved") {
      return {
        success: false,
        resolved: false,
        message: "Issue belum dapat diselesaikan karena data pada record masih belum memenuhi aturan validasi."
      };
    }

    logAction_(auth.actor, "RESOLVE", "DATA_ISSUE", issueId, clean_(resolutionNote) || "Tervalidasi ulang dan selesai.");
    return { success: true, resolved: true, status: res ? res.status : "", message: "Data tervalidasi ulang dan issue selesai." };
  });
}
