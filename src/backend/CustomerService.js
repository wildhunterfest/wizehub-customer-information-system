/******************************************************
 * CUSTOMERSERVICE.JS
 * Manajemen pelanggan (CRUD, server-side pagination,
 * duplikasi, profil lengkap, draft, arsip, permanen,
 * serta riwayat interaksi & follow-up).
 ******************************************************/

function buildCustomerConnSummaryMap_() {
  var maps = buildMasterMaps_();
  var conns = readObjects_(DB.CONNECTIONS).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var byCust = {};
  conns.forEach(function(c) {
    var cid = clean_(c.CUSTOMER_ID);
    if (!cid) return;
    if (!byCust[cid]) byCust[cid] = [];
    byCust[cid].push(enrichConnectionRow_(c, maps, null));
  });
  return byCust;
}

function apiGetCustomers(sessionToken, filters) {
  var auth = requireAuth_(sessionToken, "customer:view");
  filters = filters || {};

  var archivedOnly = isTrue_(filters.archivedOnly);
  var data = readObjects_(DB.CUSTOMERS).filter(function(x) {
    var deleted = isTrue_(x.IS_DELETED);
    if (archivedOnly ? !deleted : deleted) return false;
    return canUserAccessCustomer_(auth, x);
  });

  var connsByCust = buildCustomerConnSummaryMap_();
  var siteStatsByCust = buildSiteStatsMap_();

  if (isTrue_(filters.bundlingOnly)) {
    data = data.filter(function(x) {
      var st = siteStatsByCust[clean_(x.CUSTOMER_ID)];
      return !!(st && st.rawTotal > 0);
    });
  }
  if (isTrue_(filters.splitPaymentOnly) || clean_(filters.paymentScheme)) {
    var psFilter = clean_(filters.paymentScheme).toLowerCase();
    data = data.filter(function(x) {
      var ps = typeof buildCustomerPaymentSummary_ === "function" ? buildCustomerPaymentSummary_(x) : { isSplitPayment: false, scheme: "Full Fresh Money", barterAmount: 0 };
      if (isTrue_(filters.splitPaymentOnly) || psFilter === "split") return !!ps.isSplitPayment;
      if (psFilter === "barter") return ps.barterAmount > 0 || ps.scheme.toLowerCase().indexOf("barter") !== -1;
      if (psFilter === "fresh") return !ps.isSplitPayment && ps.barterAmount === 0;
      return ps.scheme.toLowerCase().indexOf(psFilter) !== -1;
    });
  }
  if (clean_(filters.sourceSheet)) {
    var ssFilter = clean_(filters.sourceSheet).toUpperCase();
    if (ssFilter === "MANUAL" || ssFilter === "OTHER") {
      data = data.filter(function(x) { return !clean_(x.SOURCE_SHEET); });
    } else {
      data = data.filter(function(x) { return clean_(x.SOURCE_SHEET).toUpperCase() === ssFilter; });
    }
  }
  if (clean_(filters.customerType)) {
    var t = clean_(filters.customerType).toLowerCase();
    data = data.filter(function(x) { return clean_(x.CUSTOMER_TYPE).toLowerCase() === t; });
  }
  if (clean_(filters.completenessStatus)) {
    var cs = clean_(filters.completenessStatus).toLowerCase();
    data = data.filter(function(x) { return clean_(x.COMPLETENESS_STATUS).toLowerCase() === cs; });
  }
  if (clean_(filters.externalId || filters.idPelanggan)) {
    var extTarget = typeof normalizeExternalCustomerId_ === "function"
      ? normalizeExternalCustomerId_(filters.externalId || filters.idPelanggan)
      : clean_(filters.externalId || filters.idPelanggan).toUpperCase();
    data = data.filter(function(x) {
      var xExt = typeof normalizeExternalCustomerId_ === "function"
        ? normalizeExternalCustomerId_(x.ID_PELANGGAN, parseJsonSafe_(x.EXTENDED_FIELDS_JSON, {}))
        : clean_(x.ID_PELANGGAN).toUpperCase();
      return extTarget && xExt === extTarget;
    });
  }
  if (clean_(filters.customerStatus)) {
    var st = clean_(filters.customerStatus).toLowerCase();
    data = data.filter(function(x) { return clean_(x.CUSTOMER_STATUS).toLowerCase() === st; });
  }
  if (clean_(filters.search)) {
    var q = clean_(filters.search).toLowerCase();
    data = data.filter(function(x) {
      var custConns = connsByCust[clean_(x.CUSTOMER_ID)] || [];
      var connHit = custConns.some(function(cn) {
        return clean_(cn.KETERANGAN_DATA_CENTER).toLowerCase().indexOf(q) !== -1 ||
          clean_(cn.DC_CODE).toLowerCase().indexOf(q) !== -1 ||
          clean_(cn.SWITCH_HOSTNAME).toLowerCase().indexOf(q) !== -1 ||
          clean_(cn.PORT_NAME).toLowerCase().indexOf(q) !== -1 ||
          clean_(cn.VLAN_ID).toLowerCase().indexOf(q) !== -1 ||
          clean_(cn.ALLOWED_VLANS).toLowerCase().indexOf(q) !== -1;
      });
      if (connHit) return true;
      return clean_(x.CUSTOMER_ID).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.ID_PELANGGAN).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.CUSTOMER_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.COMPANY_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.CONTACT_PERSON).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.PHONE).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.EMAIL).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.CITY).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.BRANCH).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.BRAND).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.SEGMENT).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.BANDWIDTH).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.SITE_NAME).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.IP_ADDRESS).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.SN_ONU).toLowerCase().indexOf(q) !== -1 ||
        clean_(x.EXTENDED_FIELDS_JSON).toLowerCase().indexOf(q) !== -1;
    });
  }

  var sortBy = clean_(filters.sortBy) || "CREATED_AT";
  var sortDir = clean_(filters.sortDir).toLowerCase() === "asc" ? 1 : -1;

  data.sort(function(a, b) {
    var va = a[sortBy];
    var vb = b[sortBy];
    if (sortBy === "CREATED_AT" || sortBy === "UPDATED_AT" || sortBy === "DELETED_AT") {
      var ta = va ? new Date(va).getTime() : 0;
      var tb = vb ? new Date(vb).getTime() : 0;
      return (ta - tb) * sortDir;
    }
    var sa = clean_(va).toLowerCase();
    var sb = clean_(vb).toLowerCase();
    if (sa < sb) return -1 * sortDir;
    if (sa > sb) return 1 * sortDir;
    return 0;
  });

  var total = data.length;
  var pageSize = Math.min(200, Math.max(5, parseInt(filters.pageSize, 10) || 10));
  var totalPages = Math.max(1, Math.ceil(total / pageSize));
  var page = Math.min(totalPages, Math.max(1, parseInt(filters.page, 10) || 1));
  var start = (page - 1) * pageSize;

  var pageItems = data.slice(start, start + pageSize).map(function(row) {
    var obj = toClientObject_(row);
    var custConns = connsByCust[clean_(row.CUSTOMER_ID)] || [];
    var activeConn = custConns.find(function(cn) {
      return clean_(cn.CONNECTION_STATUS).toLowerCase() === "active";
    }) || custConns[0] || null;
    obj.MRR_AFTER_TAX = formatRupiah_(obj.MRR_AFTER_TAX);
    obj.INTERCONNECTION_COUNT = custConns.length;
    obj.PRIMARY_CONNECTION_ID = activeConn ? clean_(activeConn.INTERCONNECTION_ID) : "";
    obj.INTERCONNECTION_SUMMARY = activeConn ? clean_(activeConn.KETERANGAN_DATA_CENTER) : "";
    obj.DATA_CENTER_CODE = activeConn ? clean_(activeConn.DC_CODE || activeConn.DATA_CENTER_ID) : "";
    obj.SWITCH_HOSTNAME = activeConn ? clean_(activeConn.SWITCH_HOSTNAME) : "";
    obj.PORT_NAME = activeConn ? clean_(activeConn.PORT_NAME) : "";
    obj.VLAN_MODE = activeConn ? clean_(activeConn.VLAN_MODE) : "";
    obj.VLAN_DISPLAY = activeConn
      ? (formatVlanSummarySegment_(activeConn) || clean_(activeConn.ALLOWED_VLANS || activeConn.VLAN_ID))
      : "";
    var sStats = siteStatsByCust[clean_(row.CUSTOMER_ID)] || emptySiteStats_();
    obj.SITE_TOTAL = sStats.total;
    obj.SITE_ACTIVE = sStats.active;
    obj.SITE_CHURN = sStats.churn;
    obj.SITE_TERMINATE = sStats.terminate;
    obj.SITE_INDUK = sStats.induk;
    obj.SITE_ACTIVE_MRR = sStats.activeMrrFormatted;
    var paySum = typeof buildCustomerPaymentSummary_ === "function" ? buildCustomerPaymentSummary_(row) : null;
    if (paySum) {
      obj.PAYMENT_SCHEME = paySum.scheme;
      obj.IS_SPLIT_PAYMENT = paySum.isSplitPayment;
      obj.PAYMENT_SUMMARY = paySum;
    }
    return obj;
  });

  return {
    items: pageItems,
    total: total,
    page: page,
    pageSize: pageSize,
    totalPages: totalPages
  };
}

function apiGetLocalLoopCustomerOptions(sessionToken) {
  var auth = requireAuth_(sessionToken, "interconnection:view");
  var siteStatsMap = buildSiteStatsMap_();
  return readObjects_(DB.CUSTOMERS)
    .filter(function(x) {
      return !isTrue_(x.IS_DELETED) && canUserAccessCustomer_(auth, x);
    })
    .map(function(x) {
      var st = siteStatsMap[clean_(x.CUSTOMER_ID)] || emptySiteStats_();
      return {
        CUSTOMER_ID: clean_(x.CUSTOMER_ID),
        CUSTOMER_NAME: clean_(x.CUSTOMER_NAME),
        COMPANY_NAME: clean_(x.COMPANY_NAME),
        CUSTOMER_TYPE: clean_(x.CUSTOMER_TYPE),
        SOURCE_SHEET: clean_(x.SOURCE_SHEET || x.BRAND),
        COMPLETENESS_STATUS: clean_(x.COMPLETENESS_STATUS),
        SITE_TOTAL: st.total,
        SITE_ACTIVE: st.active
      };
    })
    .sort(function(a, b) {
      var ab = a.SITE_TOTAL > 0 ? 0 : 1;
      var bb = b.SITE_TOTAL > 0 ? 0 : 1;
      if (ab !== bb) return ab - bb;
      return clean_(a.CUSTOMER_NAME).localeCompare(clean_(b.CUSTOMER_NAME));
    });
}

function apiGetCustomerDetail(sessionToken, customerId) {
  var auth = requireAuth_(sessionToken, "customer:view");
  var resolved = typeof resolveCanonicalCustomerId_ === "function"
    ? resolveCanonicalCustomerId_(customerId)
    : { customer: findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId), resolvedFromMergedId: "" };
  var customer = resolved.customer;
  if (!customer) throw new Error("Pelanggan tidak ditemukan.");
  if (!canUserAccessCustomer_(auth, customer)) {
    throw new Error("Akses ditolak untuk data pelanggan ini.");
  }

  var canonicalId = clean_(customer.CUSTOMER_ID);
  var custObj = toClientObject_(customer);
  custObj.MRR_AFTER_TAX = formatRupiah_(custObj.MRR_AFTER_TAX);
  var extFields = normalizeExtendedCurrencyFields_(parseExtendedFieldsSafe_(customer));
  if (!auth.permissions["internal_note:view"]) {
    custObj.NOTES = "";
    delete extFields.KETERANGAN;
    delete extFields.KETERANGAN_KONTRAK;
  }

  var maps = buildMasterMaps_();
  var custMap = {};
  custMap[canonicalId] = customer;

  var connections = readObjects_(DB.CONNECTIONS)
    .filter(function(c) {
      return !isTrue_(c.IS_DELETED) && clean_(c.CUSTOMER_ID) === canonicalId;
    })
    .map(function(c) { return enrichConnectionRow_(c, maps, custMap); });

  var issues = readObjects_(DB.ISSUES)
    .filter(function(i) { return clean_(i.CUSTOMER_ID) === canonicalId; })
    .sort(function(a, b) {
      return new Date(b.DETECTED_AT || 0).getTime() - new Date(a.DETECTED_AT || 0).getTime();
    })
    .map(toClientObject_);

  var interactions = readObjects_(DB.INTERACTIONS)
    .filter(function(x) {
      return !isTrue_(x.IS_DELETED) && clean_(x.CUSTOMER_ID) === canonicalId;
    })
    .map(function(x) {
      var obj = toClientObject_(x);
      if (!auth.permissions["internal_note:view"]) obj.INTERNAL_NOTE = "";
      return obj;
    })
    .sort(function(a, b) {
      return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
    });

  var connIds = connections.map(function(c) { return clean_(c.INTERCONNECTION_ID); });
  var logs = [];
  if (auth.permissions["audit:view"] || auth.role === ROLES.STAFF) {
    logs = readObjects_(DB.LOGS)
      .filter(function(l) {
        return clean_(l.ENTITY_ID) === canonicalId ||
          connIds.indexOf(clean_(l.ENTITY_ID)) !== -1;
      })
      .sort(function(a, b) {
        return new Date(b.CREATED_AT || 0).getTime() - new Date(a.CREATED_AT || 0).getTime();
      })
      .slice(0, 30)
      .map(toClientObject_);
  }

  var customerSites = readObjects_(DB.SITES).filter(function(s) {
    return !isTrue_(s.IS_DELETED) && clean_(s.CUSTOMER_ID) === canonicalId;
  }).map(formatSiteForClient_);
  var siteStatsMap = buildSiteStatsMap_(customerSites);
  var ipamAllocations = typeof getCustomerIpamAllocations_ === "function"
    ? getCustomerIpamAllocations_(canonicalId)
    : { subnets: [], addresses: [], totalCount: 0 };
  var paymentSummary = typeof buildCustomerPaymentSummary_ === "function"
    ? buildCustomerPaymentSummary_(customer, extFields)
    : null;
  var technicalAudit = typeof evaluateSingleCustomerTechnicalAudit_ === "function"
    ? evaluateSingleCustomerTechnicalAudit_(customer, extFields)
    : null;

  return {
    customer: custObj,
    canonicalCustomerId: canonicalId,
    resolvedFromMergedId: resolved.resolvedFromMergedId || "",
    extendedFields: extFields,
    paymentSummary: paymentSummary,
    technicalAudit: technicalAudit,
    sheetGroups: SHEET_COLUMN_GROUPS,
    sheetSchema: SHEET_COLUMNS_SCHEMA,
    interconnections: connections,
    sites: customerSites,
    siteStats: siteStatsMap[canonicalId] || emptySiteStats_(),
    ipamAllocations: ipamAllocations,
    issues: issues,
    interactions: interactions,
    logs: logs
  };
}

function apiAddCustomer(sessionToken, data) {
  var auth = requireAuth_(sessionToken, "customer:create");
  data = data || {};

  return withLock_(function() {
    var parentCustomerId = clean_(data.parentCustomerId);
    if (parentCustomerId) {
      var parent = findById_(DB.CUSTOMERS, "CUSTOMER_ID", parentCustomerId);
      if (!parent || isTrue_(parent.IS_DELETED)) {
        throw new Error("Pelanggan induk yang dipilih tidak ditemukan.");
      }
      if (!canUserAccessCustomer_(auth, parent)) {
        throw new Error("Akses ditolak untuk menambahkan site ke pelanggan induk ini.");
      }

      var incomingExtChild = data.extendedFields && typeof data.extendedFields === "object"
        ? Object.assign({}, data.extendedFields)
        : {};
      var resolvedSiteName = clean_(data.siteName) || clean_(incomingExtChild.SITE) || clean_(data.customerName) ||
        clean_(data.companyName) || clean_(data.address) || clean_(incomingExtChild.ALAMAT_PEMASANGAN);
      if (!resolvedSiteName) {
        return {
          success: false,
          validationFailed: true,
          fieldErrors: [{ field: "CUSTOMER_NAME", message: "Isi Nama Client / Nama Site yang akan digabung ke induk." }],
          message: "Nama Site atau Nama Client wajib diisi."
        };
      }

      var siteRes = insertCustomerSiteNoLock_(auth.actor, parent, {
        siteName: resolvedSiteName,
        siteStatus: clean_(data.siteStatus) || clean_(data.status) || "Active",
        companyName: clean_(data.companyName) || clean_(parent.COMPANY_NAME || parent.CUSTOMER_NAME),
        sourceSheet: clean_(data.sourceSheet) || clean_(parent.SOURCE_SHEET || parent.BRAND || "MANUAL"),
        noFb: clean_(incomingExtChild.NO_FB),
        externalCustomerId: clean_(incomingExtChild.EXTERNAL_CUSTOMER_ID || incomingExtChild.ID_PELANGGAN),
        bandwidth: clean_(incomingExtChild.BANDWIDTH),
        serviceName: clean_(data.serviceType) || clean_(incomingExtChild.LAYANAN),
        techClientName: clean_(incomingExtChild.NAMA_BY_TEKNIS),
        siteByOlt: clean_(incomingExtChild.SITE_BY_OLT),
        snOnu: clean_(incomingExtChild.SN_ONU),
        techService: clean_(incomingExtChild.LAYANAN_BY_TEKNIS),
        ipAddress: clean_(incomingExtChild.IP_ADDRESS),
        additionalIp: clean_(incomingExtChild.IP_ADDRESS_TAMBAHAN),
        startDate: clean_(incomingExtChild.TANGGAL_MASUK),
        endDate: clean_(incomingExtChild.TANGGAL_KELUAR),
        installAddress: clean_(data.address) || clean_(incomingExtChild.ALAMAT_PEMASANGAN),
        priceExcPpn: clean_(incomingExtChild.HARGA_SEBELUM_PPN || incomingExtChild.HARGA_SETELAH_PPN),
        notes: clean_(data.notes) || clean_(incomingExtChild.KETERANGAN)
      }, "Ditambahkan melalui Add Client ke induk " + parentCustomerId);

      if (Array.isArray(data.interconnections) && data.interconnections.length > 0) {
        data.interconnections.forEach(function(connPayload) {
          if (!connPayload) return;
          var hasAnyConnValue = clean_(connPayload.dataCenterId) || clean_(connPayload.rackId) ||
            clean_(connPayload.switchId) || clean_(connPayload.portId) || clean_(connPayload.portName) || clean_(connPayload.vlanMode);
          if (hasAnyConnValue) {
            addInterconnectionInternal_(auth, Object.assign({}, connPayload, { customerId: parentCustomerId }), isTrue_(data.saveAsDraft));
          }
        });
      }

      return {
        success: true,
        attachedToParent: true,
        customerId: parentCustomerId,
        siteRecordId: siteRes.siteRecordId,
        message: "Site '" + resolvedSiteName + "' berhasil dimasukkan ke induk '" + clean_(parent.CUSTOMER_NAME) + "'."
      };
    }

    var saveAsDraft = isTrue_(data.saveAsDraft) || clean_(data.status || data.customerStatus).toLowerCase() === "draft";
    var customerStatus = saveAsDraft ? "Draft" : (clean_(data.status || data.customerStatus) || "Active");
    var targetSourceSheet = clean_(data.sourceSheet).toUpperCase();
    if (CONFIG.SOURCE_SHEETS.indexOf(targetSourceSheet) === -1) targetSourceSheet = "";

    var incomingExt = data.extendedFields && typeof data.extendedFields === "object"
      ? Object.assign({}, data.extendedFields)
      : {};
    if (clean_(data.ipAddress) && !clean_(incomingExt.IP_ADDRESS)) {
      incomingExt.IP_ADDRESS = clean_(data.ipAddress);
    }

    var candidate = {
      CUSTOMER_TYPE: clean_(data.customerType),
      CUSTOMER_NAME: clean_(data.customerName),
      COMPANY_NAME: clean_(data.companyName),
      CUSTOMER_CATEGORY: clean_(data.category),
      CUSTOMER_STATUS: customerStatus,
      CONTACT_PERSON: clean_(data.contactPerson),
      PHONE: clean_(data.phone),
      ALTERNATIVE_PHONE: clean_(data.alternativePhone),
      EMAIL: clean_(data.email),
      ADDRESS: clean_(data.address),
      CITY: clean_(data.city),
      PROVINCE: clean_(data.province),
      CUSTOMER_SOURCE: clean_(data.source) || targetSourceSheet,
      ASSIGNED_STAFF: clean_(data.assignedStaff),
      SERVICE_TYPE: clean_(data.serviceType),
      NOTES: clean_(data.notes),
      SOURCE_SHEET: targetSourceSheet
    };
    candidate = synchronizeCoreAndExtended_(candidate, incomingExt, false, targetSourceSheet).record;

    var evalPayload = validateCustomerPayload_(candidate, saveAsDraft);
    if (!candidate.CUSTOMER_NAME || !candidate.CUSTOMER_TYPE) {
      return {
        success: false,
        validationFailed: true,
        fieldErrors: evalPayload.fieldErrors,
        message: "Nama pelanggan dan jenis pelanggan wajib diisi."
      };
    }
    if (!saveAsDraft && evalPayload.hasInvalid) {
      return {
        success: false,
        validationFailed: true,
        fieldErrors: evalPayload.fieldErrors,
        message: evalPayload.invalidFields.map(function(e) { return e.message; }).join(" ")
      };
    }

    // Hard-guard against creating a second active CUSTOMER_ID with the exact same ID_PELANGGAN
    var duplicatesAll = findCustomerDuplicates_(candidate, null);
    var exactExtDup = duplicatesAll.find(function(d) { return !!d.exactExternalIdMatch; });
    if (exactExtDup) {
      return {
        success: false,
        validationFailed: true,
        duplicateExternalId: true,
        existingCustomerId: exactExtDup.customerId,
        duplicates: duplicatesAll,
        fieldErrors: [{
          field: "ID_PELANGGAN",
          message: "ID Pelanggan '" + exactExtDup.externalId + "' sudah terdaftar pada " + exactExtDup.customerId + " (" + exactExtDup.customerName + "). Gabungkan sebagai Site di bawah induk tersebut agar tidak membuat CUSTOMER_ID ganda."
        }],
        message: "ID Pelanggan '" + exactExtDup.externalId + "' sudah dipakai oleh " + exactExtDup.customerId + " (" + exactExtDup.customerName + "). Gunakan opsi gabung ke pelanggan induk (Site) agar 1 pelanggan tetap memiliki 1 CUSTOMER_ID tunggal."
      };
    }

    if (!isTrue_(data.ignoreDuplicateWarning)) {
      if (duplicatesAll.length > 0) {
        return {
          success: false,
          requiresDuplicateConfirm: true,
          duplicates: duplicatesAll,
          message: "Ditemukan " + duplicatesAll.length + " potensi data pelanggan duplikat."
        };
      }
    }

    var allCustomers = readObjects_(DB.CUSTOMERS);
    var id = generateSequentialId_("CUS", allCustomers, "CUSTOMER_ID", 4);
    var now = new Date();

    var record = Object.assign({
      CUSTOMER_ID: id,
      SOURCE_SHEET: "",
      SOURCE_ROW: "",
      SOURCE_KEY: "",
      CREATED_AT: now,
      CREATED_BY: auth.actor,
      UPDATED_AT: "",
      UPDATED_BY: "",
      DELETED_AT: "",
      DELETED_BY: "",
      IS_DELETED: false,
      COMPLETENESS_STATUS: "Incomplete",
      LAST_SYNCED_AT: ""
    }, candidate);

    var sheetSyncRes = null;
    if (record.SOURCE_SHEET) {
      sheetSyncRes = writeCustomerToSourceSheet_(record, true);
    }

    appendObject_(DB.CUSTOMERS, record);

    // Optional inline Data Center / Switch / Port / VLAN interconnections submitted with Customer Form (all customer types).
    if (Array.isArray(data.interconnections) && data.interconnections.length > 0) {
      data.interconnections.forEach(function(connPayload) {
        if (!connPayload) return;
        var hasAnyConnValue = clean_(connPayload.dataCenterId) || clean_(connPayload.rackId) ||
          clean_(connPayload.switchId) || clean_(connPayload.portId) || clean_(connPayload.portName) || clean_(connPayload.vlanMode);
        if (hasAnyConnValue) {
          addInterconnectionInternal_(auth, Object.assign({}, connPayload, { customerId: id }), saveAsDraft);
        }
      });
    }

    var validationRes = validateCustomer_(id);
    logAction_(auth.actor, "CREATE", "CUSTOMER", id, "Menambahkan pelanggan " + record.CUSTOMER_NAME + " (" + record.CUSTOMER_TYPE + ", " + record.CUSTOMER_STATUS + ")");

    return {
      success: true,
      customerId: id,
      completenessStatus: validationRes ? validationRes.status : "Incomplete",
      message: saveAsDraft ? "Pelanggan disimpan sebagai Draft." : "Pelanggan berhasil ditambahkan."
    };
  });
}

function apiUpdateCustomer(sessionToken, customerId, data) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  data = data || {};

  return withLock_(function() {
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!customer || isTrue_(customer.IS_DELETED)) {
      throw new Error("Data pelanggan tidak ditemukan.");
    }
    if (!canUserAccessCustomer_(auth, customer)) {
      throw new Error("Akses ditolak untuk mengubah pelanggan ini.");
    }

    var prevType = clean_(customer.CUSTOMER_TYPE);
    var prevStatus = clean_(customer.CUSTOMER_STATUS);
    var nextType = data.customerType !== undefined ? clean_(data.customerType) : prevType;

    // Confirm changing from Local Loop to another type if interconnections exist (never deletes history).
    if (prevType.toLowerCase() === "local loop" &&
        nextType.toLowerCase() !== "local loop" &&
        !isTrue_(data.confirmTypeChange)) {
      var existingConns = readObjects_(DB.CONNECTIONS).filter(function(c) {
        return !isTrue_(c.IS_DELETED) && clean_(c.CUSTOMER_ID) === clean_(customerId);
      });
      if (existingConns.length > 0) {
        return {
          success: false,
          requiresTypeChangeConfirm: true,
          connectionCount: existingConns.length,
          message: "Pelanggan memiliki " + existingConns.length + " riwayat interkoneksi Local Loop. Mengubah tipe ke '" + nextType + "' akan menyembunyikan form Local Loop namun tetap menjaga histori interkoneksi. Lanjutkan?"
        };
      }
    }

    var saveAsDraft = isTrue_(data.saveAsDraft) || clean_(data.status).toLowerCase() === "draft";
    var fields = {
      customerType: "CUSTOMER_TYPE",
      customerName: "CUSTOMER_NAME",
      companyName: "COMPANY_NAME",
      category: "CUSTOMER_CATEGORY",
      status: "CUSTOMER_STATUS",
      customerStatus: "CUSTOMER_STATUS",
      contactPerson: "CONTACT_PERSON",
      phone: "PHONE",
      alternativePhone: "ALTERNATIVE_PHONE",
      email: "EMAIL",
      address: "ADDRESS",
      city: "CITY",
      province: "PROVINCE",
      source: "CUSTOMER_SOURCE",
      assignedStaff: "ASSIGNED_STAFF",
      serviceType: "SERVICE_TYPE",
      notes: "NOTES"
    };

    Object.keys(fields).forEach(function(key) {
      if (data[key] !== undefined) {
        customer[fields[key]] = clean_(data[key]);
      }
    });
    if (saveAsDraft) customer.CUSTOMER_STATUS = "Draft";
    if (data.sourceSheet !== undefined) {
      var nextSheet = clean_(data.sourceSheet).toUpperCase();
      if (!nextSheet || CONFIG.SOURCE_SHEETS.indexOf(nextSheet) !== -1) {
        if (clean_(customer.SOURCE_SHEET) !== nextSheet) {
          customer.SOURCE_ROW = "";
          customer.SOURCE_KEY = "";
        }
        customer.SOURCE_SHEET = nextSheet;
      }
    }

    var mergedExt = parseExtendedFieldsSafe_(customer);
    if (data.extendedFields && typeof data.extendedFields === "object") {
      Object.keys(data.extendedFields).forEach(function(ek) {
        var val = data.extendedFields[ek];
        if (val === "" || val === null || val === undefined) {
          delete mergedExt[ek];
        } else {
          mergedExt[ek] = val;
        }
      });
    }
    Object.assign(customer, synchronizeCoreAndExtended_(customer, mergedExt, false, clean_(customer.SOURCE_SHEET)).record);

    var evalPayload = validateCustomerPayload_(customer, saveAsDraft);
    if (!clean_(customer.CUSTOMER_NAME) || !clean_(customer.CUSTOMER_TYPE)) {
      return {
        success: false,
        validationFailed: true,
        fieldErrors: evalPayload.fieldErrors,
        message: "Nama pelanggan dan jenis pelanggan wajib diisi."
      };
    }
    if (!saveAsDraft && evalPayload.hasInvalid) {
      return {
        success: false,
        validationFailed: true,
        fieldErrors: evalPayload.fieldErrors,
        message: evalPayload.invalidFields.map(function(e) { return e.message; }).join(" ")
      };
    }

    if (!isTrue_(data.ignoreDuplicateWarning)) {
      var duplicates = findCustomerDuplicates_(customer, customerId);
      if (duplicates.length > 0) {
        return {
          success: false,
          requiresDuplicateConfirm: true,
          duplicates: duplicates,
          message: "Ditemukan " + duplicates.length + " potensi data pelanggan duplikat."
        };
      }
    }

    customer.UPDATED_AT = new Date();
    customer.UPDATED_BY = auth.actor;
    if (clean_(customer.SOURCE_SHEET)) {
      writeCustomerToSourceSheet_(customer, !customer.SOURCE_ROW);
    }
    writeObject_(DB.CUSTOMERS, customer._row, customer);

    var validationRes = validateCustomer_(customerId);
    if (Array.isArray(data.interconnections) && data.interconnections.length > 0) {
      data.interconnections.forEach(function(connPayload) {
        if (!connPayload) return;
        var hasAnyConnValue = clean_(connPayload.connectionId) || clean_(connPayload.dataCenterId) ||
          clean_(connPayload.rackId) || clean_(connPayload.switchId) ||
          clean_(connPayload.portId) || clean_(connPayload.portName) || clean_(connPayload.vlanMode);
        if (!hasAnyConnValue) return;
        if (clean_(connPayload.connectionId)) {
          updateInterconnectionInternal_(auth, clean_(connPayload.connectionId), connPayload, saveAsDraft);
        } else {
          addInterconnectionInternal_(auth, Object.assign({}, connPayload, { customerId: customerId }), saveAsDraft);
        }
      });
      validationRes = validateCustomer_(customerId);
    }

    var ipamQuarantineRes = null;
    var nextStatus = clean_(customer.CUSTOMER_STATUS);
    if (nextStatus && nextStatus.toLowerCase() !== prevStatus.toLowerCase() &&
        typeof autoQuarantineCustomerIpam_ === "function" &&
        typeof IPAM_INACTIVE_CUST_STATUS_RE_ !== "undefined" &&
        IPAM_INACTIVE_CUST_STATUS_RE_.test(nextStatus)) {
      ipamQuarantineRes = autoQuarantineCustomerIpam_(customerId, nextStatus, auth.actor, clean_(data.ticketNo));
    }

    logAction_(auth.actor, "UPDATE", "CUSTOMER", customerId,
      "Memperbarui pelanggan " + customer.CUSTOMER_NAME + (prevType !== nextType ? " (Tipe: " + prevType + " -> " + nextType + ")" : "") +
      (ipamQuarantineRes && ipamQuarantineRes.totalQuarantined ? " · Auto-Quarantine " + ipamQuarantineRes.totalQuarantined + " IP/Subnet" : ""));

    return {
      success: true,
      customerId: customerId,
      completenessStatus: validationRes ? validationRes.status : customer.COMPLETENESS_STATUS,
      ipamQuarantined: ipamQuarantineRes ? ipamQuarantineRes.totalQuarantined : 0,
      message: "Data pelanggan berhasil diperbarui." + (ipamQuarantineRes && ipamQuarantineRes.totalQuarantined ? (" (" + ipamQuarantineRes.totalQuarantined + " IP/Subnet masuk Quarantine otomatis)") : "")
    };
  });
}

function apiDeleteCustomer(sessionToken, customerId) {
  var auth = requireAuth_(sessionToken, "customer:archive");
  return withLock_(function() {
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!customer || isTrue_(customer.IS_DELETED)) {
      throw new Error("Data pelanggan tidak ditemukan.");
    }
    customer.IS_DELETED = true;
    customer.DELETED_AT = new Date();
    customer.DELETED_BY = auth.actor;
    writeObject_(DB.CUSTOMERS, customer._row, customer);

    var ipamQuarantineRes = typeof autoQuarantineCustomerIpam_ === "function"
      ? autoQuarantineCustomerIpam_(customerId, "Archived", auth.actor, "")
      : null;

    logAction_(auth.actor, "ARCHIVE", "CUSTOMER", customerId,
      "Mengarsipkan pelanggan " + customer.CUSTOMER_NAME +
      (ipamQuarantineRes && ipamQuarantineRes.totalQuarantined ? " · Auto-Quarantine " + ipamQuarantineRes.totalQuarantined + " IP/Subnet" : ""));
    return {
      success: true,
      ipamQuarantined: ipamQuarantineRes ? ipamQuarantineRes.totalQuarantined : 0,
      message: "Pelanggan berhasil diarsipkan."
    };
  });
}

function apiRestoreCustomer(sessionToken, customerId) {
  var auth = requireAuth_(sessionToken, "customer:archive");
  return withLock_(function() {
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!customer || !isTrue_(customer.IS_DELETED)) {
      throw new Error("Pelanggan arsip tidak ditemukan.");
    }
    customer.IS_DELETED = false;
    customer.DELETED_AT = "";
    customer.DELETED_BY = "";
    customer.UPDATED_AT = new Date();
    customer.UPDATED_BY = auth.actor;
    if (clean_(customer.SOURCE_SHEET)) {
      writeCustomerToSourceSheet_(customer, !customer.SOURCE_ROW);
    }
    writeObject_(DB.CUSTOMERS, customer._row, customer);

    validateCustomer_(customerId);
    logAction_(auth.actor, "RESTORE", "CUSTOMER", customerId, "Memulihkan pelanggan dari arsip: " + customer.CUSTOMER_NAME);
    return { success: true, message: "Pelanggan berhasil dipulihkan dari arsip." };
  });
}

function apiPermanentDeleteCustomer(sessionToken, customerId, confirmationText, reason) {
  var auth = requireAuth_(sessionToken, "customer:permanent_delete");
  return withLock_(function() {
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!customer) throw new Error("Pelanggan tidak ditemukan.");

    var expected = "DELETE " + clean_(customerId);
    if (clean_(confirmationText) !== expected) {
      throw new Error("Konfirmasi tidak cocok. Ketik persis: " + expected);
    }
    if (!clean_(reason)) {
      throw new Error("Alasan penghapusan permanen wajib diisi untuk audit trail.");
    }

    var custName = clean_(customer.CUSTOMER_NAME);

    // Delete related rows from bottom to top so row numbers stay accurate.
    var sheetsToPrune = [
      { sheet: DB.CONNECTIONS, field: "CUSTOMER_ID" },
      { sheet: DB.ISSUES, field: "CUSTOMER_ID" },
      { sheet: DB.INTERACTIONS, field: "CUSTOMER_ID" },
      { sheet: DB.NOTIFICATIONS, field: "TARGET_RECORD_ID" }
    ];

    sheetsToPrune.forEach(function(item) {
      var rows = readObjects_(item.sheet, true)
        .filter(function(r) { return clean_(r[item.field]) === clean_(customerId); })
        .sort(function(a, b) { return b._row - a._row; });
      rows.forEach(function(r) { deleteRowPermanent_(item.sheet, r._row); });
    });

    var freshCust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (freshCust) {
      deleteRowPermanent_(DB.CUSTOMERS, freshCust._row);
    }

    logAction_(auth.actor, "PERMANENT_DELETE", "CUSTOMER", customerId,
      "Penghapusan permanen pelanggan " + custName + ". Alasan: " + clean_(reason));
    return { success: true, message: "Pelanggan dan seluruh relasinya telah dihapus permanen." };
  });
}

function apiBulkUpdateCustomers(sessionToken, customerIds, updates) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  var ids = Array.isArray(customerIds) ? customerIds.map(clean_).filter(Boolean) : [];
  if (!ids.length) throw new Error("Pilih minimal satu pelanggan untuk diubah.");
  if (ids.length > 200) throw new Error("Maksimal 200 pelanggan per eksekusi perubahan massal.");
  updates = updates && typeof updates === "object" ? updates : {};

  var newStatus = clean_(updates.customerStatus);
  var newStaff = updates.assignedStaff !== undefined ? clean_(updates.assignedStaff) : null;
  var validStatuses = ["Active", "Prospect", "Draft", "Suspended", "Inactive"];
  if (newStatus && validStatuses.indexOf(newStatus) === -1) {
    throw new Error("Status layanan tidak valid: " + newStatus);
  }
  if (!newStatus && newStaff === null) {
    throw new Error("Pilih minimal satu perubahan (Status Layanan atau Assigned Staff).");
  }

  return withLock_(function() {
    var idSet = {};
    ids.forEach(function(id) { idSet[id] = true; });
    var all = readObjects_(DB.CUSTOMERS, true);
    var now = new Date();
    var toWrite = [];
    var skipped = 0;

    all.forEach(function(c) {
      var cid = clean_(c.CUSTOMER_ID);
      if (!idSet[cid] || isTrue_(c.IS_DELETED)) return;
      if (!canUserAccessCustomer_(auth, c)) { skipped++; return; }
      if (newStatus) c.CUSTOMER_STATUS = newStatus;
      if (newStaff !== null) c.ASSIGNED_STAFF = newStaff;
      c.UPDATED_AT = now;
      c.UPDATED_BY = auth.actor;
      toWrite.push(c);
    });

    if (toWrite.length > 0) {
      writeObjectsBatch_(DB.CUSTOMERS, toWrite);
      invalidateSheetCache_(DB.CUSTOMERS);
    }
    var summaryParts = [];
    if (newStatus) summaryParts.push("Status=" + newStatus);
    if (newStaff !== null) summaryParts.push("Staff=" + (newStaff || "(kosong)"));
    logAction_(auth.actor, "UPDATE", "CUSTOMER", "BULK_" + toWrite.length,
      "Perubahan massal " + toWrite.length + " pelanggan (" + summaryParts.join(", ") + ").");
    return {
      success: true,
      updatedCount: toWrite.length,
      skippedCount: skipped,
      message: toWrite.length + " pelanggan berhasil diperbarui secara massal (" + summaryParts.join(", ") + ")."
    };
  });
}

function apiSaveInteraction(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "interaction:manage");
  payload = payload || {};

  return withLock_(function() {
    var customerId = clean_(payload.customerId);
    var customer = findById_(DB.CUSTOMERS, "CUSTOMER_ID", customerId);
    if (!customer || isTrue_(customer.IS_DELETED)) {
      throw new Error("Pelanggan tidak ditemukan.");
    }
    if (!canUserAccessCustomer_(auth, customer)) {
      throw new Error("Akses ditolak.");
    }

    var summary = clean_(payload.summary);
    if (!summary) throw new Error("Ringkasan interaksi wajib diisi.");

    var interactionId = clean_(payload.interactionId) || generateId_("INT");
    var now = new Date();

    appendObject_(DB.INTERACTIONS, {
      INTERACTION_ID: interactionId,
      CUSTOMER_ID: customerId,
      INTERACTION_TYPE: clean_(payload.interactionType) || "Log Interaksi",
      CHANNEL: clean_(payload.channel) || "Phone",
      SUMMARY: summary,
      FOLLOW_UP_DATE: clean_(payload.followUpDate),
      FOLLOW_UP_STATUS: clean_(payload.followUpStatus) || "Open",
      PIC: clean_(payload.pic) || auth.actor,
      INTERNAL_NOTE: clean_(payload.internalNote),
      CREATED_AT: now,
      CREATED_BY: auth.actor,
      UPDATED_AT: now,
      IS_DELETED: false
    });

    logAction_(auth.actor, "CREATE", "INTERACTION", customerId, "Mencatat interaksi (" + (payload.channel || "Phone") + "): " + summary.substring(0, 80));
    return { success: true, interactionId: interactionId, message: "Interaksi & follow-up berhasil disimpan." };
  });
}

function apiUpdateInteractionStatus(sessionToken, interactionId, nextStatus) {
  var auth = requireAuth_(sessionToken, "interaction:manage");
  return withLock_(function() {
    var item = findById_(DB.INTERACTIONS, "INTERACTION_ID", interactionId);
    if (!item || isTrue_(item.IS_DELETED)) throw new Error("Data interaksi tidak ditemukan.");
    item.FOLLOW_UP_STATUS = clean_(nextStatus) || "Done";
    item.UPDATED_AT = new Date();
    writeObject_(DB.INTERACTIONS, item._row, item);
    logAction_(auth.actor, "UPDATE", "INTERACTION", item.CUSTOMER_ID, "Status follow-up " + interactionId + " -> " + item.FOLLOW_UP_STATUS);
    return { success: true, message: "Status follow-up diperbarui." };
  });
}
