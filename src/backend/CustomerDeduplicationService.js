/******************************************************
 * CUSTOMERDEDUPLICATIONSERVICE.JS
 * Audit, deteksi klaster duplikat pelanggan, pemilihan
 * CUSTOMER_ID kanonik tunggal, dan konsolidasi cascade
 * lintas seluruh tabel relasi tanpa kehilangan data.
 ******************************************************/

function normalizeExternalCustomerId_(rawVal, extObj) {
  var candidates = [rawVal];
  if (extObj && typeof extObj === "object") {
    candidates.push(extObj.ID_PELANGGAN, extObj.EXTERNAL_CUSTOMER_ID, extObj.CID_ERP);
  }
  for (var i = 0; i < candidates.length; i++) {
    var s = clean_(candidates[i]).toUpperCase().replace(/\s+/g, "");
    if (!s || s === "-" || s === "0" || s === "N/A" || s === "NA" || s === "NONE" || s === "NULL") continue;
    return s;
  }
  return "";
}

function normalizeDedupCompanyName_(rawName) {
  var s = clean_(rawName).toUpperCase();
  if (!s) return "";
  s = s.replace(/\([^)]*\)/g, " ");
  s = s.replace(/[^A-Z0-9\s]/g, " ");
  s = s.replace(/\b(PT|CV|UD|PD|FA|TBK|PERSERO|LTD|INC|CORP)\b/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s.length >= 3 ? s : "";
}

function getCustomerNumericSeq_(cid) {
  var m = clean_(cid).match(/^CUS-(\d+)$/i);
  return m ? parseInt(m[1], 10) : 999999999;
}

function extractCustomerExtSafe_(cust) {
  return parseJsonSafe_(cust && cust.EXTENDED_FIELDS_JSON, {});
}

function buildCustomerRelationStats_() {
  var stats = {};
  function bump(cid, field) {
    var id = clean_(cid);
    if (!id) return;
    if (!stats[id]) stats[id] = { sites: 0, interconnections: 0, ipamAddresses: 0, ipamSubnets: 0, interactions: 0, issues: 0 };
    stats[id][field]++;
  }
  (readObjects_(DB.SITES) || []).forEach(function(r) { if (!isTrue_(r.IS_DELETED)) bump(r.CUSTOMER_ID, "sites"); });
  (readObjects_(DB.CONNECTIONS) || []).forEach(function(r) { if (!isTrue_(r.IS_DELETED)) bump(r.CUSTOMER_ID, "interconnections"); });
  (readObjects_(DB.IPAM_ADDRESSES) || []).forEach(function(r) { if (!isTrue_(r.IS_DELETED)) bump(r.CUSTOMER_ID, "ipamAddresses"); });
  (readObjects_(DB.IPAM_SUBNETS) || []).forEach(function(r) { if (!isTrue_(r.IS_DELETED)) bump(r.CUSTOMER_ID, "ipamSubnets"); });
  (readObjects_(DB.INTERACTIONS) || []).forEach(function(r) { if (!isTrue_(r.IS_DELETED)) bump(r.CUSTOMER_ID, "interactions"); });
  (readObjects_(DB.ISSUES) || []).forEach(function(r) { if (clean_(r.ISSUE_STATUS) !== "Resolved") bump(r.CUSTOMER_ID, "issues"); });
  return stats;
}

function scoreCustomerCanonicalCandidate_(cust, relStats) {
  var cid = clean_(cust.CUSTOMER_ID);
  var rel = relStats[cid] || { sites: 0, interconnections: 0, ipamAddresses: 0, ipamSubnets: 0, interactions: 0, issues: 0 };
  var ext = extractCustomerExtSafe_(cust);
  var extId = normalizeExternalCustomerId_(cust.ID_PELANGGAN, ext);
  var linkScore = (rel.sites * 12) + (rel.interconnections * 10) + (rel.ipamAddresses * 7) + (rel.ipamSubnets * 7) + (rel.interactions * 4);
  var isActive = clean_(cust.CUSTOMER_STATUS).toLowerCase() === "active" ? 1 : 0;
  var isComplete = clean_(cust.COMPLETENESS_STATUS).toLowerCase() === "complete" ? 1 : 0;
  var hasExtId = extId ? 1 : 0;

  var coreFields = [
    cust.COMPANY_NAME, cust.CONTACT_PERSON, cust.PHONE, cust.EMAIL,
    cust.ADDRESS, cust.CITY, cust.SERVICE_TYPE, cust.BANDWIDTH,
    cust.IP_ADDRESS, cust.MRR_AFTER_TAX, cust.SOURCE_SHEET
  ];
  var richness = coreFields.filter(function(v) { return clean_(v) !== ""; }).length + Object.keys(ext).length;
  var hasTechConflict = (typeof isTechnicalFieldConflictingForCustomer_ === "function" &&
    (isTechnicalFieldConflictingForCustomer_(cust, ext, "NAMA_BY_TEKNIS", ext.NAMA_BY_TEKNIS) ||
     isTechnicalFieldConflictingForCustomer_(cust, ext, "SITE", ext.SITE || cust.SITE_NAME))) ? 1 : 0;
  var seq = getCustomerNumericSeq_(cid);

  return {
    linkScore: linkScore,
    isActive: isActive,
    hasTechConflict: hasTechConflict,
    isComplete: isComplete,
    hasExtId: hasExtId,
    richness: richness,
    seq: seq
  };
}

function compareCanonicalCandidates_(a, b, relStats) {
  var sa = scoreCustomerCanonicalCandidate_(a, relStats);
  var sb = scoreCustomerCanonicalCandidate_(b, relStats);
  if (sb.linkScore !== sa.linkScore) return sb.linkScore - sa.linkScore;
  if (sb.isActive !== sa.isActive) return sb.isActive - sa.isActive;
  if (sa.hasTechConflict !== sb.hasTechConflict) return sa.hasTechConflict - sb.hasTechConflict;
  if (sb.isComplete !== sa.isComplete) return sb.isComplete - sa.isComplete;
  if (sb.hasExtId !== sa.hasExtId) return sb.hasExtId - sa.hasExtId;
  if (sb.richness !== sa.richness) return sb.richness - sa.richness;
  return sa.seq - sb.seq;
}

function formatDedupMemberSummary_(cust, relStats) {
  var cid = clean_(cust.CUSTOMER_ID);
  var ext = extractCustomerExtSafe_(cust);
  var rel = relStats[cid] || { sites: 0, interconnections: 0, ipamAddresses: 0, ipamSubnets: 0, interactions: 0, issues: 0 };
  return {
    customerId: cid,
    externalId: normalizeExternalCustomerId_(cust.ID_PELANGGAN, ext),
    sourceSheet: clean_(cust.SOURCE_SHEET || cust.BRAND),
    customerName: clean_(cust.CUSTOMER_NAME),
    companyName: clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME),
    customerType: clean_(cust.CUSTOMER_TYPE),
    serviceType: clean_(cust.SERVICE_TYPE),
    bandwidth: clean_(cust.BANDWIDTH),
    mrrAfterTax: clean_(cust.MRR_AFTER_TAX),
    phone: clean_(cust.PHONE),
    ipAddress: clean_(cust.IP_ADDRESS),
    siteName: clean_(cust.SITE_NAME),
    status: clean_(cust.CUSTOMER_STATUS),
    completeness: clean_(cust.COMPLETENESS_STATUS),
    relations: rel
  };
}

function auditCustomerDuplicatesInternal_(options) {
  options = options || {};
  var activeCustomers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var relStats = buildCustomerRelationStats_();

  var n = activeCustomers.length;
  var parent = [];
  var reasonsByIdx = [];
  for (var i = 0; i < n; i++) {
    parent[i] = i;
    reasonsByIdx[i] = {};
  }

  function find(x) {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  function union(a, b, reason) {
    var ra = find(a);
    var rb = find(b);
    if (ra !== rb) parent[rb] = ra;
    reasonsByIdx[a][reason] = true;
    reasonsByIdx[b][reason] = true;
  }

  // Precompute normalized metadata
  var meta = activeCustomers.map(function(c) {
    var ext = extractCustomerExtSafe_(c);
    return {
      cid: clean_(c.CUSTOMER_ID),
      extId: normalizeExternalCustomerId_(c.ID_PELANGGAN, ext),
      sheet: clean_(c.SOURCE_SHEET || c.BRAND).toUpperCase(),
      normName: normalizeDedupCompanyName_(c.COMPANY_NAME || c.CUSTOMER_NAME),
      phone: normalizePhone_(c.PHONE),
      ip: clean_(c.IP_ADDRESS)
    };
  });

  // Rule 1: Exact normalized ID_PELANGGAN (same ERP customer ID)
  var byExtId = {};
  for (var i1 = 0; i1 < n; i1++) {
    var eid = meta[i1].extId;
    if (!eid) continue;
    if (byExtId[eid] === undefined) byExtId[eid] = i1;
    else union(byExtId[eid], i1, "EXACT_ID_PELANGGAN");
  }

  // Rule 2: Exact normalized company name + compatible sheet + non-conflicting ID_PELANGGAN
  var byNormName = {};
  for (var i2 = 0; i2 < n; i2++) {
    var nm = meta[i2].normName;
    if (!nm) continue;
    if (!byNormName[nm]) byNormName[nm] = [];
    byNormName[nm].push(i2);
  }

  var reviewClusters = [];
  Object.keys(byNormName).forEach(function(nm) {
    var idxs = byNormName[nm];
    if (idxs.length < 2) return;

    // Check if there are conflicting non-empty external IDs in this name group
    var distinctExtIds = {};
    idxs.forEach(function(idx) {
      if (meta[idx].extId) distinctExtIds[meta[idx].extId] = true;
    });
    var extIdList = Object.keys(distinctExtIds);

    for (var a = 0; a < idxs.length; a++) {
      for (var b = a + 1; b < idxs.length; b++) {
        var ia = idxs[a];
        var ib = idxs[b];
        var ma = meta[ia];
        var mb = meta[ib];
        // Never auto-union two records that explicitly carry DIFFERENT non-empty ID_PELANGGAN
        if (ma.extId && mb.extId && ma.extId !== mb.extId) continue;

        var sameSheetOrBlank = (!ma.sheet || !mb.sheet || ma.sheet === mb.sheet);
        var sameContact = (ma.phone && mb.phone && ma.phone === mb.phone) || (ma.ip && mb.ip && ma.ip === mb.ip);

        if (sameSheetOrBlank) {
          union(ia, ib, "EXACT_COMPANY_AND_SHEET");
        } else if (sameContact) {
          union(ia, ib, "EXACT_COMPANY_AND_CONTACT");
        }
      }
    }

    if (extIdList.length > 1) {
      reviewClusters.push({
        normalizedName: nm,
        externalIds: extIdList,
        reason: "Nama perusahaan identik namun ID_PELANGGAN berbeda (" + extIdList.join(", ") + ") — perlu tinjauan manual sebelum digabung.",
        members: idxs.map(function(idx) { return formatDedupMemberSummary_(activeCustomers[idx], relStats); })
      });
    }
  });

  // Collect clusters with >= 2 records
  var groups = {};
  for (var k = 0; k < n; k++) {
    var root = find(k);
    if (!groups[root]) groups[root] = [];
    groups[root].push(k);
  }

  var clusters = [];
  var totalExcessRecords = 0;
  var byExtIdClusters = 0;
  var byNameClusters = 0;
  var affectedRelations = { sites: 0, interconnections: 0, ipamAddresses: 0, ipamSubnets: 0, interactions: 0 };

  Object.keys(groups).forEach(function(rootKey) {
    var idxs = groups[rootKey];
    if (idxs.length < 2) return;

    var membersRaw = idxs.map(function(idx) { return activeCustomers[idx]; });
    membersRaw.sort(function(a, b) { return compareCanonicalCandidates_(a, b, relStats); });

    var reasonSet = {};
    idxs.forEach(function(idx) {
      Object.keys(reasonsByIdx[idx]).forEach(function(r) { reasonSet[r] = true; });
    });
    var reasons = Object.keys(reasonSet);
    if (reasonSet.EXACT_ID_PELANGGAN) byExtIdClusters++;
    else byNameClusters++;

    var master = membersRaw[0];
    var dups = membersRaw.slice(1);
    totalExcessRecords += dups.length;

    dups.forEach(function(d) {
      var rel = relStats[clean_(d.CUSTOMER_ID)] || {};
      affectedRelations.sites += rel.sites || 0;
      affectedRelations.interconnections += rel.interconnections || 0;
      affectedRelations.ipamAddresses += rel.ipamAddresses || 0;
      affectedRelations.ipamSubnets += rel.ipamSubnets || 0;
      affectedRelations.interactions += rel.interactions || 0;
    });

    var masterSummary = formatDedupMemberSummary_(master, relStats);
    var clusterKey = masterSummary.externalId
      ? ("EXT:" + masterSummary.externalId)
      : ("NAME:" + normalizeDedupCompanyName_(master.COMPANY_NAME || master.CUSTOMER_NAME) + "|" + clean_(master.SOURCE_SHEET));

    clusters.push({
      clusterKey: clusterKey,
      matchReasons: reasons,
      totalRecords: membersRaw.length,
      duplicateCount: dups.length,
      recommendedMasterId: masterSummary.customerId,
      externalId: masterSummary.externalId,
      companyName: masterSummary.companyName,
      sourceSheet: masterSummary.sourceSheet,
      master: masterSummary,
      duplicates: dups.map(function(d) { return formatDedupMemberSummary_(d, relStats); })
    });
  });

  clusters.sort(function(a, b) {
    return (b.totalRecords - a.totalRecords) || String(a.companyName).localeCompare(String(b.companyName));
  });

  var splitSiteAudit = typeof auditSplitPaymentSitesInternal_ === "function"
    ? auditSplitPaymentSitesInternal_()
    : { summary: { affectedCustomers: 0, misclassifiedSiteRows: 0 }, groups: [] };

  return {
    auditedAt: new Date().toISOString(),
    summary: {
      totalActiveCustomers: activeCustomers.length,
      duplicateClusters: clusters.length,
      excessDuplicateRecords: totalExcessRecords,
      uniqueCustomersAfterDedup: activeCustomers.length - totalExcessRecords,
      byExactExternalId: byExtIdClusters,
      byNameAndContact: byNameClusters,
      manualReviewClusters: reviewClusters.length,
      misclassifiedSplitPaymentCustomers: splitSiteAudit.summary.affectedCustomers,
      misclassifiedSplitPaymentSites: splitSiteAudit.summary.misclassifiedSiteRows,
      affectedRelations: affectedRelations
    },
    clusters: clusters,
    reviewClusters: reviewClusters,
    splitPaymentSites: splitSiteAudit.groups || []
  };
}

function consolidateCustomerClusterNoLock_(actor, masterId, duplicateIds, contextCache) {
  var allCustomers = contextCache.customers;
  var byId = contextCache.customersById;
  var master = byId[clean_(masterId)];
  if (!master || isTrue_(master.IS_DELETED)) {
    throw new Error("Pelanggan master kanonik tidak ditemukan: " + masterId);
  }

  var dupObjs = [];
  (duplicateIds || []).forEach(function(did) {
    var cleanDid = clean_(did);
    if (!cleanDid || cleanDid === clean_(masterId)) return;
    var obj = byId[cleanDid];
    if (obj && !isTrue_(obj.IS_DELETED)) dupObjs.push(obj);
  });
  if (dupObjs.length === 0) {
    return { mergedCount: 0, masterId: clean_(masterId), sitesAdded: 0, relationsRepointed: 0 };
  }

  var now = new Date();
  var masterExt = extractCustomerExtSafe_(master);
  var mergedFromSet = {};
  if (Array.isArray(masterExt.MERGED_FROM_IDS)) {
    masterExt.MERGED_FROM_IDS.forEach(function(x) { if (clean_(x)) mergedFromSet[clean_(x)] = true; });
  }

  // Track existing site signatures on master to prevent creating redundant site rows
  var existingSiteSigs = {};
  contextCache.sites.forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    if (clean_(s.CUSTOMER_ID) !== clean_(masterId)) return;
    var sig = [
      clean_(s.SITE_NAME).toLowerCase(),
      clean_(s.NO_FB).toLowerCase(),
      clean_(s.IP_ADDRESS).toLowerCase(),
      clean_(s.PRICE_EXC_PPN).toLowerCase(),
      clean_(s.BANDWIDTH).toLowerCase()
    ].join("|");
    existingSiteSigs[sig] = true;
  });

  var dupIdSet = {};
  var sitesAdded = 0;
  var splitsAdded = 0;
  var relationsRepointed = 0;

  var backfillCoreFields = [
    "ID_PELANGGAN", "COMPANY_NAME", "CONTACT_PERSON", "PHONE", "ALTERNATIVE_PHONE",
    "EMAIL", "ADDRESS", "CITY", "PROVINCE", "CUSTOMER_SOURCE", "ASSIGNED_STAFF",
    "SERVICE_TYPE", "SOURCE_SHEET", "BRAND", "BRANCH", "SEGMENT",
    "BANDWIDTH", "SITE_NAME", "IP_ADDRESS", "SN_ONU", "CONTRACT_STATUS", "MRR_AFTER_TAX"
  ];

  dupObjs.forEach(function(dup) {
    var dupId = clean_(dup.CUSTOMER_ID);
    dupIdSet[dupId] = true;
    mergedFromSet[dupId] = true;

    var dupExt = extractCustomerExtSafe_(dup);
    if (Array.isArray(dupExt.MERGED_FROM_IDS)) {
      dupExt.MERGED_FROM_IDS.forEach(function(x) { if (clean_(x)) mergedFromSet[clean_(x)] = true; });
    }

    // 1. Backfill missing core & extended fields on master (guard against copying conflicting technical fields!)
    var dupHasTechConflict = typeof isTechnicalFieldConflictingForCustomer_ === "function" &&
      (isTechnicalFieldConflictingForCustomer_(master, masterExt, "NAMA_BY_TEKNIS", dupExt.NAMA_BY_TEKNIS) ||
       isTechnicalFieldConflictingForCustomer_(master, masterExt, "SITE", dupExt.SITE || dup.SITE_NAME));
    var techCoreSet = { SITE_NAME: true, IP_ADDRESS: true, SN_ONU: true };
    var techExtSet = {
      NAMA_BY_TEKNIS: true, SITE: true, SITE_BY_OLT: true, SN_ONU: true,
      LAYANAN_BY_TEKNIS: true, IP_ADDRESS: true, IP_ADDRESS_TAMBAHAN: true,
      DETAIL_PERANGKAT: true, PENYESUAIAN_JARINGAN_BILLING: true, SITE_ID_LAMA: true
    };
    backfillCoreFields.forEach(function(field) {
      if (dupHasTechConflict && techCoreSet[field]) return;
      if (!clean_(master[field]) && clean_(dup[field])) {
        master[field] = dup[field];
      }
    });
    if (clean_(master.CUSTOMER_STATUS).toLowerCase() !== "active" && clean_(dup.CUSTOMER_STATUS).toLowerCase() === "active") {
      master.CUSTOMER_STATUS = "Active";
    }
    if (clean_(dup.CUSTOMER_TYPE).toLowerCase() === "local loop" && clean_(master.CUSTOMER_TYPE).toLowerCase() !== "local loop") {
      // Keep primary type unless master is Other/empty
      if (!clean_(master.CUSTOMER_TYPE) || clean_(master.CUSTOMER_TYPE).toLowerCase() === "other") {
        master.CUSTOMER_TYPE = dup.CUSTOMER_TYPE;
      }
    }
    Object.keys(dupExt).forEach(function(k) {
      if (k === "MERGED_FROM_IDS") return;
      if (dupHasTechConflict && techExtSet[k]) return;
      if (typeof isTechnicalFieldConflictingForCustomer_ === "function" &&
          isTechnicalFieldConflictingForCustomer_(master, masterExt, k, dupExt[k])) {
        return;
      }
      if ((masterExt[k] === undefined || clean_(masterExt[k]) === "") && clean_(dupExt[k]) !== "") {
        masterExt[k] = dupExt[k];
      }
    });

    // 2. Preserve distinct billing/service line WITHOUT misclassifying single-site Split Payment as Multi-Site Bundling!
    var dupHasOwnSites = contextCache.sites.some(function(s) {
      return !isTrue_(s.IS_DELETED) && clean_(s.CUSTOMER_ID) === dupId;
    });
    var diffMrr = clean_(dup.MRR_AFTER_TAX) && clean_(dup.MRR_AFTER_TAX) !== clean_(master.MRR_AFTER_TAX);
    var diffSite = clean_(dup.SITE_NAME) && clean_(dup.SITE_NAME).toLowerCase() !== clean_(master.SITE_NAME).toLowerCase();
    var diffIp = clean_(dup.IP_ADDRESS) && clean_(dup.IP_ADDRESS) !== clean_(master.IP_ADDRESS);
    var diffBw = clean_(dup.BANDWIDTH) && clean_(dup.BANDWIDTH).toLowerCase() !== clean_(master.BANDWIDTH).toLowerCase();
    var diffFb = clean_(dupExt.NO_FB) && clean_(dupExt.NO_FB) !== clean_(masterExt.NO_FB);
    var compDisplay = clean_(master.COMPANY_NAME || master.CUSTOMER_NAME);
    var dupTextBlob = [dup.SERVICE_TYPE, dup.BANDWIDTH, dup.NOTES, dupExt.LAYANAN, dupExt.KETERANGAN].filter(Boolean).join(" ");
    var dupPayMeta = typeof detectPaymentComponentMeta_ === "function"
      ? detectPaymentComponentMeta_(dupTextBlob, compDisplay)
      : { hasExplicitKeyword: false, method: "Fresh Money", partnerProduct: "" };

    if (!dupHasOwnSites && (diffMrr || diffSite || diffIp || diffBw || diffFb || dupPayMeta.hasExplicitKeyword)) {
      var samePhysicalSite = typeof isSamePhysicalSiteRecords_ === "function"
        ? isSamePhysicalSiteRecords_(master, dup, compDisplay)
        : (!diffSite && !diffIp);

      if (samePhysicalSite && typeof ensureMasterBaseSplitComponent_ === "function") {
        // SAME physical site -> Store inside PAYMENT_SPLITS (Fresh Money / Barter / Walanja), NOT inside Multi-Site Bundling!
        var dupPriceNum = parseCurrencyNumber_(dupExt.HARGA_SEBELUM_PPN || dup.MRR_AFTER_TAX) || 0;
        if (dupPriceNum > 0 || dupPayMeta.hasExplicitKeyword) {
          var splitRes = ensureMasterBaseSplitComponent_(master, masterExt, {
            method: dupPayMeta.hasExplicitKeyword ? dupPayMeta.method : "Split Billing",
            partnerProduct: dupPayMeta.partnerProduct || "",
            serviceLabel: clean_(dup.SERVICE_TYPE || dupExt.LAYANAN) + (clean_(dup.BANDWIDTH) ? (" " + clean_(dup.BANDWIDTH)) : ""),
            noFb: clean_(dupExt.NO_FB || masterExt.NO_FB),
            amount: dupPriceNum,
            periodStart: clean_(dupExt.TANGGAL_MASUK),
            periodEnd: clean_(dupExt.TANGGAL_KELUAR),
            status: clean_(dup.CUSTOMER_STATUS) || "Active",
            notes: "Komponen split payment digabung dari duplikat " + dupId
          });
          masterExt = splitRes.ext;
          if (splitRes.added) splitsAdded++;
          if (splitRes.summary && splitRes.summary.totalAmount > 0) {
            master.MRR_AFTER_TAX = formatRupiah_(splitRes.summary.totalAmount);
            masterExt.HARGA_SETELAH_PPN = master.MRR_AFTER_TAX;
          }
        }
      } else if (!samePhysicalSite) {
        // GENUINELY DIFFERENT physical site -> Preserve in PELANGGAN_SITES (true Multi-Site Bundling)
        var siteName = clean_(dup.SITE_NAME) || clean_(dupExt.SITE) ||
          (clean_(dup.SERVICE_TYPE) ? (clean_(dup.SERVICE_TYPE) + (clean_(dup.BANDWIDTH) ? " " + clean_(dup.BANDWIDTH) : "")) : ("Layanan " + dupId));
        var sitePrice = clean_(dupExt.HARGA_SEBELUM_PPN) || clean_(dup.MRR_AFTER_TAX);
        var newSig = [
          siteName.toLowerCase(),
          clean_(dupExt.NO_FB).toLowerCase(),
          clean_(dup.IP_ADDRESS).toLowerCase(),
          sitePrice.toLowerCase(),
          clean_(dup.BANDWIDTH).toLowerCase()
        ].join("|");

        if (!existingSiteSigs[newSig]) {
          existingSiteSigs[newSig] = true;
          var siteId = contextCache.nextSiteId();
          var siteRec = {
            SITE_RECORD_ID: siteId,
            CUSTOMER_ID: clean_(masterId),
            COMPANY_NAME: compDisplay,
            SOURCE_SHEET: clean_(dup.SOURCE_SHEET || master.SOURCE_SHEET || "DEDUP"),
            SOURCE_TAB: "DEDUP_MERGE",
            NO_FB: clean_(dupExt.NO_FB),
            EXTERNAL_CUSTOMER_ID: normalizeExternalCustomerId_(dup.ID_PELANGGAN, dupExt) || normalizeExternalCustomerId_(master.ID_PELANGGAN, masterExt),
            SITE_NAME: siteName,
            BANDWIDTH: clean_(dup.BANDWIDTH),
            SERVICE_NAME: clean_(dup.SERVICE_TYPE),
            TECH_CLIENT_NAME: clean_(dupExt.NAMA_BY_TEKNIS),
            SITE_BY_OLT: clean_(dupExt.SITE_BY_OLT),
            SN_ONU: clean_(dup.SN_ONU),
            TECH_SERVICE: clean_(dupExt.LAYANAN_BY_TEKNIS),
            IP_ADDRESS: clean_(dup.IP_ADDRESS),
            ADDITIONAL_IP: clean_(dupExt.IP_ADDRESS_TAMBAHAN),
            START_DATE: clean_(dupExt.TANGGAL_MASUK),
            END_DATE: clean_(dupExt.TANGGAL_KELUAR),
            INSTALL_ADDRESS: clean_(dup.ADDRESS),
            PRICE_EXC_PPN: sitePrice,
            SITE_STATUS: clean_(dup.CUSTOMER_STATUS) || "Active",
            MATCH_STATUS: "Matched",
            STATUS_REASON: "Site fisik terpisah dikonsolidasi dari duplikat " + dupId,
            NOTES: "Site dari " + dupId + (clean_(dup.MRR_AFTER_TAX) ? (" · " + clean_(dup.MRR_AFTER_TAX)) : ""),
            CREATED_AT: now,
            CREATED_BY: actor,
            UPDATED_AT: now,
            UPDATED_BY: actor,
            IS_DELETED: false
          };
          contextCache.sites.push(siteRec);
          contextCache.newSites.push(siteRec);
          sitesAdded++;
        }
      }
    }

    // 3. Retire duplicate customer cleanly (soft-delete + clear SOURCE_KEY/SOURCE_ROW so SheetSync never re-collides)
    var prevNotes = clean_(dup.NOTES);
    var mergeTag = "[MERGED_INTO: " + clean_(masterId) + "]";
    dup.IS_DELETED = true;
    dup.CUSTOMER_STATUS = "Merged";
    dup.DELETED_AT = now;
    dup.DELETED_BY = actor;
    dup.UPDATED_AT = now;
    dup.UPDATED_BY = actor;
    dup.SOURCE_ROW = "";
    dup.SOURCE_KEY = "";
    dup.NOTES = prevNotes ? (prevNotes + " | " + mergeTag) : mergeTag;
    contextCache.dirtyCustomers[dupId] = dup;
  });

  // Update master metadata
  masterExt.MERGED_FROM_IDS = Object.keys(mergedFromSet).sort();
  master.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(masterExt);
  master.UPDATED_AT = now;
  master.UPDATED_BY = actor;
  contextCache.dirtyCustomers[clean_(masterId)] = master;

  // 4. Cascade foreign-key re-pointing across ALL related tables
  var masterDisplayName = clean_(master.COMPANY_NAME || master.CUSTOMER_NAME);

  contextCache.sites.forEach(function(s) {
    if (isTrue_(s.IS_DELETED) || !dupIdSet[clean_(s.CUSTOMER_ID)]) return;
    var sig = [
      clean_(s.SITE_NAME).toLowerCase(),
      clean_(s.NO_FB).toLowerCase(),
      clean_(s.IP_ADDRESS).toLowerCase(),
      clean_(s.PRICE_EXC_PPN).toLowerCase(),
      clean_(s.BANDWIDTH).toLowerCase()
    ].join("|");
    if (existingSiteSigs[sig]) {
      s.IS_DELETED = true;
      s.STATUS_REASON = "Site duplikat dibersihkan saat merge ke " + clean_(masterId);
      s.UPDATED_AT = now;
      s.UPDATED_BY = actor;
    } else {
      existingSiteSigs[sig] = true;
      s.CUSTOMER_ID = clean_(masterId);
      s.COMPANY_NAME = masterDisplayName;
      s.UPDATED_AT = now;
      s.UPDATED_BY = actor;
      relationsRepointed++;
    }
    if (s._row) contextCache.dirtySites[clean_(s.SITE_RECORD_ID)] = s;
  });

  contextCache.connections.forEach(function(c) {
    if (isTrue_(c.IS_DELETED) || !dupIdSet[clean_(c.CUSTOMER_ID)]) return;
    c.CUSTOMER_ID = clean_(masterId);
    c.UPDATED_AT = now;
    c.UPDATED_BY = actor;
    if (c._row) contextCache.dirtyConnections[clean_(c.INTERCONNECTION_ID)] = c;
    relationsRepointed++;
  });

  contextCache.ipamAddresses.forEach(function(a) {
    if (isTrue_(a.IS_DELETED) || !dupIdSet[clean_(a.CUSTOMER_ID)]) return;
    a.CUSTOMER_ID = clean_(masterId);
    a.CUSTOMER_NAME = masterDisplayName;
    a.UPDATED_AT = now;
    a.UPDATED_BY = actor;
    if (a._row) contextCache.dirtyIpamAddresses[clean_(a.IP_RECORD_ID)] = a;
    relationsRepointed++;
  });

  contextCache.ipamSubnets.forEach(function(sb) {
    if (isTrue_(sb.IS_DELETED) || !dupIdSet[clean_(sb.CUSTOMER_ID)]) return;
    sb.CUSTOMER_ID = clean_(masterId);
    sb.CUSTOMER_NAME = masterDisplayName;
    sb.UPDATED_AT = now;
    sb.UPDATED_BY = actor;
    if (sb._row) contextCache.dirtyIpamSubnets[clean_(sb.SUBNET_ID)] = sb;
    relationsRepointed++;
  });

  contextCache.interactions.forEach(function(it) {
    if (isTrue_(it.IS_DELETED) || !dupIdSet[clean_(it.CUSTOMER_ID)]) return;
    it.CUSTOMER_ID = clean_(masterId);
    it.UPDATED_AT = now;
    if (it._row) contextCache.dirtyInteractions[clean_(it.INTERACTION_ID)] = it;
    relationsRepointed++;
  });

  var existingIssueKeys = {};
  contextCache.issues.forEach(function(iss) {
    if (clean_(iss.CUSTOMER_ID) === clean_(masterId) && clean_(iss.ISSUE_STATUS) !== "Resolved") {
      existingIssueKeys[clean_(iss.INTERCONNECTION_ID) + "|" + clean_(iss.FIELD_NAME)] = true;
    }
  });
  contextCache.issues.forEach(function(iss) {
    if (!dupIdSet[clean_(iss.CUSTOMER_ID)]) return;
    var ikey = clean_(iss.INTERCONNECTION_ID) + "|" + clean_(iss.FIELD_NAME);
    if (clean_(iss.ISSUE_STATUS) !== "Resolved" && existingIssueKeys[ikey]) {
      iss.ISSUE_STATUS = "Resolved";
      iss.RESOLVED_AT = now;
    } else {
      iss.CUSTOMER_ID = clean_(masterId);
      if (clean_(iss.ISSUE_STATUS) !== "Resolved") existingIssueKeys[ikey] = true;
    }
    if (iss._row) contextCache.dirtyIssues[clean_(iss.ISSUE_ID)] = iss;
    relationsRepointed++;
  });

  contextCache.notifications.forEach(function(nf) {
    if (!dupIdSet[clean_(nf.TARGET_RECORD_ID)]) return;
    nf.TARGET_RECORD_ID = clean_(masterId);
    if (nf._row) contextCache.dirtyNotifications[clean_(nf.NOTIFICATION_ID)] = nf;
    relationsRepointed++;
  });

  return {
    masterId: clean_(masterId),
    mergedIds: Object.keys(dupIdSet),
    mergedCount: dupObjs.length,
    sitesAdded: sitesAdded,
    splitsAdded: splitsAdded,
    relationsRepointed: relationsRepointed
  };
}

function createDedupExecutionContext_() {
  var customers = readObjects_(DB.CUSTOMERS) || [];
  var customersById = {};
  customers.forEach(function(c) { customersById[clean_(c.CUSTOMER_ID)] = c; });

  var sites = readObjects_(DB.SITES) || [];
  var maxSiteNum = 0;
  sites.forEach(function(s) {
    var m = clean_(s.SITE_RECORD_ID).match(/^SIT-(\d+)$/i);
    if (m) maxSiteNum = Math.max(maxSiteNum, parseInt(m[1], 10));
  });

  return {
    customers: customers,
    customersById: customersById,
    sites: sites,
    connections: readObjects_(DB.CONNECTIONS) || [],
    ipamAddresses: readObjects_(DB.IPAM_ADDRESSES) || [],
    ipamSubnets: readObjects_(DB.IPAM_SUBNETS) || [],
    interactions: readObjects_(DB.INTERACTIONS) || [],
    issues: readObjects_(DB.ISSUES) || [],
    notifications: readObjects_(DB.NOTIFICATIONS) || [],
    newSites: [],
    dirtyCustomers: {},
    dirtySites: {},
    dirtyConnections: {},
    dirtyIpamAddresses: {},
    dirtyIpamSubnets: {},
    dirtyInteractions: {},
    dirtyIssues: {},
    dirtyNotifications: {},
    nextSiteId: function() {
      maxSiteNum++;
      var s = String(maxSiteNum);
      while (s.length < 4) s = "0" + s;
      return "SIT-" + s;
    }
  };
}

function flushDedupExecutionContext_(ctx) {
  function vals(map) { return Object.keys(map).map(function(k) { return map[k]; }); }
  var dc = vals(ctx.dirtyCustomers);
  var ds = vals(ctx.dirtySites);
  var dconn = vals(ctx.dirtyConnections);
  var dia = vals(ctx.dirtyIpamAddresses);
  var dis = vals(ctx.dirtyIpamSubnets);
  var dint = vals(ctx.dirtyInteractions);
  var diss = vals(ctx.dirtyIssues);
  var dnf = vals(ctx.dirtyNotifications);

  if (dc.length) writeObjectsBatch_(DB.CUSTOMERS, dc);
  if (ds.length) writeObjectsBatch_(DB.SITES, ds);
  if (ctx.newSites.length) appendObjectsBatch_(DB.SITES, ctx.newSites);
  if (dconn.length) writeObjectsBatch_(DB.CONNECTIONS, dconn);
  if (dia.length) writeObjectsBatch_(DB.IPAM_ADDRESSES, dia);
  if (dis.length) writeObjectsBatch_(DB.IPAM_SUBNETS, dis);
  if (dint.length) writeObjectsBatch_(DB.INTERACTIONS, dint);
  if (diss.length) writeObjectsBatch_(DB.ISSUES, diss);
  if (dnf.length) writeObjectsBatch_(DB.NOTIFICATIONS, dnf);
}

/**
 * Resolves a retired/merged CUS-xxxx alias back to its active canonical CUSTOMER_ID
 * so external bots or legacy links continue working seamlessly after deduplication.
 */
function resolveCanonicalCustomerId_(customerId) {
  var targetId = clean_(customerId);
  if (!targetId) return { customer: null, resolvedFromMergedId: "" };
  var direct = findById_(DB.CUSTOMERS, "CUSTOMER_ID", targetId);
  if (direct && !isTrue_(direct.IS_DELETED)) {
    return { customer: direct, resolvedFromMergedId: "" };
  }
  if (direct) {
    var m = clean_(direct.NOTES).match(/\[MERGED_INTO:\s*(CUS-\d+)\]/i);
    if (m) {
      var hops = 0;
      var curId = m[1].toUpperCase();
      while (curId && hops < 5) {
        hops++;
        var cand = findById_(DB.CUSTOMERS, "CUSTOMER_ID", curId);
        if (cand && !isTrue_(cand.IS_DELETED)) {
          return { customer: cand, resolvedFromMergedId: targetId };
        }
        var nextM = cand ? clean_(cand.NOTES).match(/\[MERGED_INTO:\s*(CUS-\d+)\]/i) : null;
        curId = nextM ? nextM[1].toUpperCase() : "";
      }
    }
  }
  // Fallback scan MERGED_FROM_IDS inside active customers
  var all = readObjects_(DB.CUSTOMERS) || [];
  for (var i = 0; i < all.length; i++) {
    if (isTrue_(all[i].IS_DELETED)) continue;
    var ext = extractCustomerExtSafe_(all[i]);
    if (Array.isArray(ext.MERGED_FROM_IDS) && ext.MERGED_FROM_IDS.indexOf(targetId) !== -1) {
      return { customer: all[i], resolvedFromMergedId: targetId };
    }
  }
  return { customer: direct, resolvedFromMergedId: "" };
}

function apiAuditCustomerDuplicates(sessionToken) {
  requireAuth_(sessionToken, "customer:view");
  return auditCustomerDuplicatesInternal_({});
}

function apiConsolidateCustomerDuplicates(sessionToken, options) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  options = options || {};
  return withLock_(function() {
    var audit = auditCustomerDuplicatesInternal_({});
    var clusterKeyFilter = clean_(options.clusterKey);
    var preferredMasterId = clean_(options.masterId);
    var explicitDupIds = Array.isArray(options.duplicateIds) ? options.duplicateIds : null;

    var ctx = createDedupExecutionContext_();
    var results = [];
    var totalMergedRecords = 0;
    var totalSitesAdded = 0;
    var totalSplitsAdded = 0;
    var totalRelationsRepointed = 0;

    if (preferredMasterId && explicitDupIds && explicitDupIds.length > 0) {
      var singleRes = consolidateCustomerClusterNoLock_(auth.actor, preferredMasterId, explicitDupIds, ctx);
      results.push(singleRes);
      totalMergedRecords += singleRes.mergedCount;
      totalSitesAdded += singleRes.sitesAdded;
      totalSplitsAdded += singleRes.splitsAdded || 0;
      totalRelationsRepointed += singleRes.relationsRepointed;
    } else {
      var targets = clusterKeyFilter
        ? audit.clusters.filter(function(c) { return c.clusterKey === clusterKeyFilter; })
        : audit.clusters;

      targets.forEach(function(cl) {
        var useMaster = (clusterKeyFilter && preferredMasterId) ? preferredMasterId : cl.recommendedMasterId;
        var allIds = [cl.master.customerId].concat(cl.duplicates.map(function(d) { return d.customerId; }));
        var dupIds = allIds.filter(function(id) { return id !== useMaster; });
        var r = consolidateCustomerClusterNoLock_(auth.actor, useMaster, dupIds, ctx);
        if (r.mergedCount > 0) {
          results.push(r);
          totalMergedRecords += r.mergedCount;
          totalSitesAdded += r.sitesAdded;
          totalSplitsAdded += r.splitsAdded || 0;
          totalRelationsRepointed += r.relationsRepointed;
        }
      });
    }

    if (totalMergedRecords > 0) {
      flushDedupExecutionContext_(ctx);
    }

    // Reclassify any same-physical-site Split Payment rows sitting in PELANGGAN_SITES (e.g., Fresh Money + Semi Barter on 1 site)
    var splitMigrateRes = { customersUpdated: 0, sitesMigrated: 0, splitsCreated: 0 };
    if (options.reclassifySplitSites !== false && typeof migrateSplitPaymentSitesNoLock_ === "function") {
      var migrateTargetCust = clusterKeyFilter && results[0] ? results[0].masterId : "";
      splitMigrateRes = migrateSplitPaymentSitesNoLock_(auth.actor, migrateTargetCust);
      totalSplitsAdded += splitMigrateRes.splitsCreated || 0;
    }

    if (totalMergedRecords > 0 || splitMigrateRes.sitesMigrated > 0) {
      if (!options.skipValidation) {
        runBatchValidationNoLock_(auth.actor, { skipNotifications: true });
      }
      logAction_(auth.actor, "DEDUP_MERGE", "CUSTOMER", clusterKeyFilter || "ALL",
        "Konsolidasi duplikat pelanggan: " + results.length + " klaster, " + totalMergedRecords +
        " record duplikat digabung ke ID kanonik tunggal (+" + totalSplitsAdded + " komponen Split Payment, +" +
        totalSitesAdded + " site fisik, " + splitMigrateRes.sitesMigrated + " baris Split Payment dipindah dari Bundling, " +
        totalRelationsRepointed + " relasi diperbarui).");
    }

    var afterAudit = auditCustomerDuplicatesInternal_({});
    return {
      success: true,
      clustersMerged: results.length,
      recordsMerged: totalMergedRecords,
      sitesPreserved: totalSitesAdded,
      splitsPreserved: totalSplitsAdded,
      splitSitesMigrated: splitMigrateRes.sitesMigrated || 0,
      relationsRepointed: totalRelationsRepointed,
      details: results,
      remainingDuplicates: afterAudit.summary.duplicateClusters,
      remainingExcessRecords: afterAudit.summary.excessDuplicateRecords,
      remainingSplitPaymentSites: afterAudit.summary.misclassifiedSplitPaymentSites || 0,
      message: (totalMergedRecords > 0 || splitMigrateRes.sitesMigrated > 0)
        ? ("Konsolidasi selesai: " + totalMergedRecords + " CUSTOMER_ID duplikat digabung dari " + results.length +
           " klaster, " + splitMigrateRes.sitesMigrated + " baris Split Payment dipindahkan dari Bundling ke Skema Pembayaran (+" +
           totalSplitsAdded + " komponen split, " + totalRelationsRepointed + " relasi diperbarui).")
        : "Database sudah bersih — tidak ada duplikat pelanggan maupun salah klasifikasi Split Payment."
    };
  });
}
