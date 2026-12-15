/******************************************************
 * VALIDATIONSERVICE.JS
 * Aturan validasi dinamis, validasi format field,
 * dan deteksi potensi duplikasi pelanggan.
 ******************************************************/

function getActiveValidationRules_() {
  return readObjects_(DB.VALIDATION_RULES).filter(function(r) {
    return isTrue_(r.ACTIVE);
  });
}

function validateCustomerPayload_(customerObj, isDraft, rules) {
  var activeRules = rules || getActiveValidationRules_();
  var cType = clean_(customerObj.CUSTOMER_TYPE);
  var fieldErrors = [];
  var missingFields = [];
  var invalidFields = [];

  function pushError(field, message, category, severity) {
    fieldErrors.push({
      field: field,
      message: message,
      category: category, // 'INVALID' | 'MISSING' | 'NEEDS_REVIEW'
      severity: severity || "Medium"
    });
    if (category === "INVALID") invalidFields.push({ field: field, message: message, severity: severity || "Medium" });
    else missingFields.push({ field: field, message: message, severity: severity || "Medium" });
  }

  // Always check format validity if values are provided (even in Draft).
  var email = clean_(customerObj.EMAIL);
  var phone = clean_(customerObj.PHONE);
  var altPhone = clean_(customerObj.ALTERNATIVE_PHONE);

  if (email && !isValidEmail_(email)) {
    pushError("EMAIL", "Format email tidak valid (contoh: nama@perusahaan.com).", "INVALID", "Medium");
  }
  if (phone && !isValidPhone_(phone)) {
    pushError("PHONE", "Format nomor telepon utama tidak valid (7–15 digit).", "INVALID", "Medium");
  }
  if (altPhone && !isValidPhone_(altPhone)) {
    pushError("ALTERNATIVE_PHONE", "Format nomor telepon alternatif tidak valid (7–15 digit).", "INVALID", "Low");
  }

  // Always require Customer Name & Customer Type to save even a Draft.
  if (!clean_(customerObj.CUSTOMER_NAME)) {
    pushError("CUSTOMER_NAME", "Nama pelanggan wajib diisi.", "MISSING", "High");
  }
  if (!cType) {
    pushError("CUSTOMER_TYPE", "Jenis pelanggan wajib dipilih.", "MISSING", "High");
  }

  // Evaluate configurable VALIDATION_RULES.
  activeRules.forEach(function(rule) {
    var ruleType = clean_(rule.CUSTOMER_TYPE);
    if (ruleType !== "ALL" && ruleType.toLowerCase() !== cType.toLowerCase()) return;

    var field = clean_(rule.FIELD_NAME);
    var vType = clean_(rule.VALIDATION_TYPE).toUpperCase();
    var required = isTrue_(rule.REQUIRED);
    var msg = clean_(rule.ERROR_MESSAGE) || ("Field " + field + " perlu dilengkapi.");
    var sev = clean_(rule.SEVERITY) || "Medium";

    if (field === "CUSTOMER_NAME" || field === "CUSTOMER_TYPE") return; // Checked above
    if (field === "INTERCONNECTION") return; // Checked in DataCompletenessService

    if (vType === "CONTACT_ANY" || field === "PHONE_OR_EMAIL") {
      if (required && !phone && !email && !altPhone) {
        pushError("PHONE_OR_EMAIL", msg, "MISSING", sev);
      }
      return;
    }

    if (vType === "REQUIRED") {
      if (required && !clean_(customerObj[field])) {
        pushError(field, msg, "MISSING", sev);
      }
      return;
    }

    if (vType === "RECOMMENDED" && required && !isDraft) {
      if (!clean_(customerObj[field])) {
        pushError(field, msg, "MISSING", sev);
      }
      return;
    }
  });

  return {
    fieldErrors: fieldErrors,
    missingFields: missingFields,
    invalidFields: invalidFields,
    hasInvalid: invalidFields.length > 0,
    hasMissing: missingFields.length > 0
  };
}

function findCustomerDuplicates_(candidate, excludeCustomerId) {
  var candExtObj = parseJsonSafe_(candidate.EXTENDED_FIELDS_JSON, {});
  var candExtId = typeof normalizeExternalCustomerId_ === "function"
    ? normalizeExternalCustomerId_(candidate.idPelanggan || candidate.ID_PELANGGAN || candidate.externalCustomerId, candExtObj)
    : clean_(candidate.idPelanggan || candidate.ID_PELANGGAN).toUpperCase();
  var candPhone = normalizePhone_(candidate.phone || candidate.PHONE);
  var candAltPhone = normalizePhone_(candidate.alternativePhone || candidate.ALTERNATIVE_PHONE);
  var candEmail = clean_(candidate.email || candidate.EMAIL).toLowerCase();
  var candName = clean_(candidate.customerName || candidate.CUSTOMER_NAME).toLowerCase();
  var candCompany = clean_(candidate.companyName || candidate.COMPANY_NAME).toLowerCase();
  var candNormComp = typeof normalizeDedupCompanyName_ === "function"
    ? normalizeDedupCompanyName_(candidate.companyName || candidate.COMPANY_NAME || candidate.customerName || candidate.CUSTOMER_NAME)
    : "";

  var customers = readObjects_(DB.CUSTOMERS).filter(function(c) {
    return !isTrue_(c.IS_DELETED) && clean_(c.CUSTOMER_ID) !== clean_(excludeCustomerId);
  });

  var matches = [];

  customers.forEach(function(c) {
    var reasons = [];
    var existingExtObj = parseJsonSafe_(c.EXTENDED_FIELDS_JSON, {});
    var existingExtId = typeof normalizeExternalCustomerId_ === "function"
      ? normalizeExternalCustomerId_(c.ID_PELANGGAN, existingExtObj)
      : clean_(c.ID_PELANGGAN).toUpperCase();
    var existingPhone = normalizePhone_(c.PHONE);
    var existingAlt = normalizePhone_(c.ALTERNATIVE_PHONE);
    var existingEmail = clean_(c.EMAIL).toLowerCase();
    var existingName = clean_(c.CUSTOMER_NAME).toLowerCase();
    var existingCompany = clean_(c.COMPANY_NAME).toLowerCase();
    var existingNormComp = typeof normalizeDedupCompanyName_ === "function"
      ? normalizeDedupCompanyName_(c.COMPANY_NAME || c.CUSTOMER_NAME)
      : "";

    var exactExternalIdMatch = !!(candExtId && existingExtId && candExtId === existingExtId);
    if (exactExternalIdMatch) {
      reasons.push("ID Pelanggan eksternal identik (" + candExtId + ")");
    }
    if (candPhone && (candPhone === existingPhone || candPhone === existingAlt)) {
      reasons.push("Nomor telepon utama sama (" + c.PHONE + ")");
    }
    if (candAltPhone && (candAltPhone === existingPhone || candAltPhone === existingAlt)) {
      reasons.push("Nomor telepon alternatif sama");
    }
    if (candEmail && existingEmail && candEmail === existingEmail) {
      reasons.push("Email sama (" + c.EMAIL + ")");
    }
    if ((candName && existingName && candName === existingName &&
        (!candCompany || !existingCompany || candCompany === existingCompany)) ||
        (candNormComp && existingNormComp && candNormComp === existingNormComp && (!candExtId || !existingExtId || candExtId === existingExtId))) {
      reasons.push("Nama pelanggan / perusahaan identik");
    }

    if (reasons.length > 0) {
      matches.push({
        customerId: clean_(c.CUSTOMER_ID),
        externalId: existingExtId,
        customerName: clean_(c.CUSTOMER_NAME),
        companyName: clean_(c.COMPANY_NAME),
        phone: clean_(c.PHONE),
        email: clean_(c.EMAIL),
        status: clean_(c.CUSTOMER_STATUS),
        exactExternalIdMatch: exactExternalIdMatch,
        reasons: reasons
      });
    }
  });

  return matches;
}

function apiGetValidationRules(sessionToken) {
  requireAuth_(sessionToken, "master:view");
  return readObjects_(DB.VALIDATION_RULES).map(toClientObject_);
}

function apiSaveValidationRule(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "master:manage");
  payload = payload || {};

  return withLock_(function() {
    var ruleId = clean_(payload.ruleId);
    var customerType = clean_(payload.customerType) || "ALL";
    var fieldName = clean_(payload.fieldName).toUpperCase();
    var required = isTrue_(payload.required);
    var validationType = clean_(payload.validationType).toUpperCase() || "REQUIRED";
    var active = payload.active === undefined ? true : isTrue_(payload.active);
    var errorMessage = clean_(payload.errorMessage);
    var severity = clean_(payload.severity) || "Medium";

    if (!fieldName) throw new Error("Field Name wajib diisi.");
    if (!errorMessage) throw new Error("Pesan error validasi wajib diisi.");

    var allRules = readObjects_(DB.VALIDATION_RULES);

    if (ruleId) {
      var existing = findById_(DB.VALIDATION_RULES, "RULE_ID", ruleId);
      if (!existing) throw new Error("Validation rule tidak ditemukan.");
      existing.CUSTOMER_TYPE = customerType;
      existing.FIELD_NAME = fieldName;
      existing.REQUIRED = required;
      existing.VALIDATION_TYPE = validationType;
      existing.ACTIVE = active;
      existing.ERROR_MESSAGE = errorMessage;
      existing.SEVERITY = severity;
      writeObject_(DB.VALIDATION_RULES, existing._row, existing);
      logAction_(auth.actor, "UPDATE", "VALIDATION_RULE", ruleId, "Mengubah rule " + fieldName + " (" + customerType + ")");
      return { success: true, ruleId: ruleId, message: "Validation rule diperbarui." };
    } else {
      var newId = generateSequentialId_("RULE", allRules, "RULE_ID", 3);
      appendObject_(DB.VALIDATION_RULES, {
        RULE_ID: newId,
        CUSTOMER_TYPE: customerType,
        FIELD_NAME: fieldName,
        REQUIRED: required,
        VALIDATION_TYPE: validationType,
        ACTIVE: active,
        ERROR_MESSAGE: errorMessage,
        SEVERITY: severity
      });
      logAction_(auth.actor, "CREATE", "VALIDATION_RULE", newId, "Menambahkan rule " + fieldName + " (" + customerType + ")");
      return { success: true, ruleId: newId, message: "Validation rule ditambahkan." };
    }
  });
}
