/******************************************************
 * PAYMENTSCHEMESERVICE.JS
 * Pengelolaan Skema Pembayaran & Split Payment Pelanggan
 * (Fresh Money + Barter / Semi Barter / Produk Walanja)
 * Terpisah tegas dari Multi-Site Bundling (khusus >1 site fisik).
 ******************************************************/

function detectPaymentComponentMeta_(textBlob, companyHint) {
  var raw = clean_(textBlob);
  var lower = raw.toLowerCase();
  var compLower = clean_(companyHint).toLowerCase();

  var ratioMatch = raw.match(/(\d{1,2}\s*:\s*\d{1,2})/);
  var ratioStr = ratioMatch ? ratioMatch[1].replace(/\s+/g, "") : "";

  var isWalanja = /walanja/i.test(raw);
  var isSemiBarter = /semi[\s-]*barter/i.test(raw);
  var isBarter = isWalanja || isSemiBarter || /\bbarter\b|voucher|kompensasi|kontra\s*prestasi|contra/i.test(raw);
  var isFreshMoney = /fresh\s*money|\bcash\b|\btunai\b|invoice\s*normal/i.test(raw);

  var isHotelLike = /\b(hotel|suites|suite|resort|villa|inn|hospitality|penginapan|homestay|condotel)\b/i.test(compLower + " " + lower);

  var method = "Fresh Money";
  var category = "fresh_money";
  var partnerProduct = "";

  if (isWalanja) {
    method = isSemiBarter ? "Semi Barter" : "Barter";
    category = "barter";
    partnerProduct = "Walanja";
  } else if (isSemiBarter) {
    method = "Semi Barter";
    category = "barter";
    partnerProduct = isHotelLike ? "Walanja" : "Produk Mitra";
  } else if (isBarter) {
    method = "Barter";
    category = "barter";
    partnerProduct = isHotelLike ? "Walanja" : "Produk Mitra";
  } else if (isFreshMoney) {
    method = "Fresh Money";
    category = "fresh_money";
  }

  return {
    hasExplicitKeyword: isFreshMoney || isBarter,
    method: method,
    category: category,
    partnerProduct: partnerProduct,
    ratio: ratioStr
  };
}

function normalizeSiteLocationToken_(raw) {
  return clean_(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(jl|jalan|no|nomor|kec|kecamatan|kel|kelurahan|kota|kab|kabupaten|rt|rw)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractPhysicalSiteFingerprint_(rec) {
  rec = rec || {};
  var snOnu = clean_(rec.SN_ONU || rec.snOnu).toUpperCase().replace(/\s+/g, "");
  var ip = clean_(rec.IP_ADDRESS || rec.ipAddress).replace(/\s+/g, "");
  var siteName = normalizeSiteLocationToken_(rec.SITE_NAME || rec.siteName || rec.SITE_BY_OLT || rec.siteByOlt);
  var addr = normalizeSiteLocationToken_(rec.INSTALL_ADDRESS || rec.installAddress || rec.ADDRESS || rec.address).slice(0, 48);
  var noFb = clean_(rec.NO_FB || rec.noFb).toUpperCase().replace(/\s+/g, "");

  return {
    snOnu: (snOnu && snOnu !== "-" && snOnu !== "0") ? snOnu : "",
    ip: (ip && ip !== "-" && ip !== "0") ? ip : "",
    siteName: siteName,
    addr: addr,
    noFb: (noFb && noFb !== "-") ? noFb : ""
  };
}

/**
 * Returns true if two records/rows belonging to the same customer represent
 * the SAME physical site (so differing prices/payment terms are Split Payment,
 * NOT Multi-Site Bundling).
 */
function isSamePhysicalSiteRecords_(recA, recB, companyHint) {
  var fa = extractPhysicalSiteFingerprint_(recA);
  var fb = extractPhysicalSiteFingerprint_(recB);

  var textA = [recA.SERVICE_NAME, recA.serviceName, recA.SERVICE_TYPE, recA.serviceType, recA.NOTES, recA.notes, recA.TECH_SERVICE, recA.techService].filter(Boolean).join(" ");
  var textB = [recB.SERVICE_NAME, recB.serviceName, recB.SERVICE_TYPE, recB.serviceType, recB.NOTES, recB.notes, recB.TECH_SERVICE, recB.techService].filter(Boolean).join(" ");
  var metaA = detectPaymentComponentMeta_(textA, companyHint);
  var metaB = detectPaymentComponentMeta_(textB, companyHint);
  var hasPaymentKeyword = metaA.hasExplicitKeyword || metaB.hasExplicitKeyword;

  // Strong hardware/network identity match -> definitely 1 physical site
  if (fa.snOnu && fb.snOnu && fa.snOnu === fb.snOnu) return true;
  if (fa.ip && fb.ip && fa.ip === fb.ip) {
    // Unless explicitly different site names AND different addresses
    var bothSiteDiff = fa.siteName && fb.siteName && fa.siteName !== fb.siteName;
    var bothAddrDiff = fa.addr && fb.addr && fa.addr !== fb.addr;
    if (!(bothSiteDiff && bothAddrDiff)) return true;
  }

  // Same No. FB + same site name or same address -> 1 contract/site split billing
  if (fa.noFb && fb.noFb && fa.noFb === fb.noFb) {
    if (!fa.siteName || !fb.siteName || fa.siteName === fb.siteName) return true;
    if (fa.addr && fb.addr && fa.addr === fb.addr) return true;
  }

  // Same site name AND same address (or both site names empty/identical and addresses match/empty)
  if (fa.siteName && fb.siteName && fa.siteName === fb.siteName) {
    if (!fa.addr || !fb.addr || fa.addr === fb.addr) return true;
  }
  if (!fa.siteName && !fb.siteName && (!fa.addr || !fb.addr || fa.addr === fb.addr)) {
    return true;
  }

  // Explicit split payment keyword (Fresh Money / Semi Barter / Barter / Walanja) without conflicting physical hardware
  if (hasPaymentKeyword) {
    var diffSn = fa.snOnu && fb.snOnu && fa.snOnu !== fb.snOnu;
    var diffIp = fa.ip && fb.ip && fa.ip !== fb.ip;
    var diffAddr = fa.addr && fb.addr && fa.addr !== fb.addr;
    if (!diffSn && !diffIp && !diffAddr) return true;
  }

  return false;
}

function normalizePaymentSplitsArray_(rawSplits, companyHint) {
  var list = Array.isArray(rawSplits) ? rawSplits : [];
  var cleaned = [];
  list.forEach(function(item, idx) {
    if (!item || typeof item !== "object") return;
    var rawAmt = item.amount !== undefined && item.amount !== "" ? item.amount : item.amountFormatted;
    var amtNum = typeof rawAmt === "number" ? rawAmt : parseCurrencyNumber_(rawAmt);
    if (amtNum === null || !isFinite(amtNum) || amtNum < 0) amtNum = 0;

    var inferred = detectPaymentComponentMeta_(
      [item.method, item.partnerProduct, item.serviceLabel, item.notes].filter(Boolean).join(" "),
      companyHint
    );
    var method = clean_(item.method) || inferred.method || "Fresh Money";
    var isBarterCat = /barter|walanja|voucher|kompensasi|contra/i.test(method) || clean_(item.category) === "barter";
    var partnerProduct = clean_(item.partnerProduct);
    if (isBarterCat && !partnerProduct && inferred.partnerProduct) {
      partnerProduct = inferred.partnerProduct;
    }
    var splitId = clean_(item.splitId) || ("SPL-" + String(idx + 1).padStart(2, "0"));

    cleaned.push({
      splitId: splitId,
      method: method,
      category: isBarterCat ? "barter" : "fresh_money",
      partnerProduct: partnerProduct,
      serviceLabel: clean_(item.serviceLabel),
      noFb: clean_(item.noFb),
      amount: Math.round(amtNum),
      amountFormatted: amtNum > 0 ? formatRupiah_(amtNum) : "Rp 0",
      percentage: 0,
      periodStart: clean_(item.periodStart),
      periodEnd: clean_(item.periodEnd),
      status: clean_(item.status) || "Active",
      notes: clean_(item.notes)
    });
  });

  var activeTotal = 0;
  cleaned.forEach(function(s) {
    if (clean_(s.status).toLowerCase() !== "inactive" && clean_(s.status).toLowerCase() !== "terminate") {
      activeTotal += s.amount;
    }
  });
  cleaned.forEach(function(s) {
    s.percentage = activeTotal > 0 ? Math.round((s.amount / activeTotal) * 1000) / 10 : 0;
  });
  return cleaned;
}

function buildCustomerPaymentSummary_(customer, extObj) {
  var ext = extObj || parseJsonSafe_(customer && customer.EXTENDED_FIELDS_JSON, {});
  var compHint = clean_(customer && (customer.COMPANY_NAME || customer.CUSTOMER_NAME));
  var splits = normalizePaymentSplitsArray_(ext.PAYMENT_SPLITS, compHint);

  var freshMoneyAmount = 0;
  var barterAmount = 0;
  var activeSplits = [];
  var productSet = {};

  splits.forEach(function(s) {
    var st = clean_(s.status).toLowerCase();
    if (st === "inactive" || st === "terminate") return;
    activeSplits.push(s);
    if (s.category === "barter") {
      barterAmount += s.amount;
      if (s.partnerProduct) productSet[s.partnerProduct] = true;
    } else {
      freshMoneyAmount += s.amount;
    }
  });

  var totalAmount = freshMoneyAmount + barterAmount;
  var isSplitPayment = activeSplits.length >= 2 || (freshMoneyAmount > 0 && barterAmount > 0);

  var scheme = clean_(ext.PAYMENT_SCHEME);
  if (freshMoneyAmount > 0 && barterAmount > 0) {
    scheme = "Split Payment (Fresh Money + Barter)";
  } else if (barterAmount > 0 && freshMoneyAmount === 0) {
    scheme = "Full Barter";
  } else if (activeSplits.length >= 2) {
    scheme = "Split Payment";
  } else {
    // Check if single customer record itself carries barter keyword in SERVICE_TYPE/NOTES
    var singleMeta = detectPaymentComponentMeta_(
      [customer && customer.SERVICE_TYPE, customer && customer.NOTES, ext.LAYANAN, ext.KETERANGAN].filter(Boolean).join(" "),
      compHint
    );
    if (!scheme) {
      if (singleMeta.category === "barter") scheme = singleMeta.method === "Semi Barter" ? "Split Payment (Semi Barter)" : "Full Barter";
      else scheme = "Full Fresh Money";
    }
    if (totalAmount === 0) {
      var mrrNum = parseCurrencyNumber_(customer && customer.MRR_AFTER_TAX);
      if (mrrNum && mrrNum > 0) {
        totalAmount = mrrNum;
        if (singleMeta.category === "barter") {
          barterAmount = mrrNum;
          if (singleMeta.partnerProduct) productSet[singleMeta.partnerProduct] = true;
        } else {
          freshMoneyAmount = mrrNum;
        }
      }
    }
  }

  return {
    scheme: scheme,
    isSplitPayment: isSplitPayment,
    splitCount: splits.length,
    activeSplitCount: activeSplits.length,
    totalAmount: totalAmount,
    totalFormatted: totalAmount > 0 ? formatRupiah_(totalAmount) : "",
    freshMoneyAmount: freshMoneyAmount,
    freshMoneyFormatted: freshMoneyAmount > 0 ? formatRupiah_(freshMoneyAmount) : "",
    barterAmount: barterAmount,
    barterFormatted: barterAmount > 0 ? formatRupiah_(barterAmount) : "",
    freshMoneyPct: totalAmount > 0 ? Math.round((freshMoneyAmount / totalAmount) * 1000) / 10 : (freshMoneyAmount > 0 ? 100 : 0),
    barterPct: totalAmount > 0 ? Math.round((barterAmount / totalAmount) * 1000) / 10 : 0,
    partnerProducts: Object.keys(productSet),
    splits: splits
  };
}

function appendPaymentSplitToExt_(extObj, compInput, companyHint) {
  var ext = Object.assign({}, extObj || {});
  var existing = normalizePaymentSplitsArray_(ext.PAYMENT_SPLITS, companyHint);
  var rawAmt = compInput.amount !== undefined && compInput.amount !== "" ? compInput.amount : compInput.amountFormatted;
  var amtNum = typeof rawAmt === "number" ? rawAmt : parseCurrencyNumber_(rawAmt);
  if (amtNum === null || !isFinite(amtNum) || amtNum < 0) amtNum = 0;

  var inferred = detectPaymentComponentMeta_(
    [compInput.method, compInput.partnerProduct, compInput.serviceLabel, compInput.notes].filter(Boolean).join(" "),
    companyHint
  );
  var method = clean_(compInput.method) || inferred.method || "Fresh Money";
  var isBarter = /barter|walanja|voucher|kompensasi|contra/i.test(method) || inferred.category === "barter";
  var partnerProduct = clean_(compInput.partnerProduct) || (isBarter ? inferred.partnerProduct : "");

  // Deduplicate or upgrade generic placeholder with richer component on the same amount
  var sig = [
    method.toLowerCase(),
    partnerProduct.toLowerCase(),
    String(Math.round(amtNum)),
    clean_(compInput.noFb).toLowerCase(),
    clean_(compInput.serviceLabel).toLowerCase()
  ].join("|");

  var already = existing.some(function(s) {
    return [
      clean_(s.method).toLowerCase(),
      clean_(s.partnerProduct).toLowerCase(),
      String(Math.round(s.amount || 0)),
      clean_(s.noFb).toLowerCase(),
      clean_(s.serviceLabel).toLowerCase()
    ].join("|") === sig;
  });
  if (already) return { ext: ext, added: false };

  // If an identical nominal already exists as a generic placeholder (e.g., from CUS-xxxx dedup) or identical category+amount without a distinct No.FB, upgrade in place instead of double-counting!
  var amtRounded = Math.round(amtNum);
  var incomingCat = isBarter ? "barter" : "fresh_money";
  var upgradeIdx = -1;
  for (var u = 0; u < existing.length; u++) {
    var cur = existing[u];
    if (Math.round(cur.amount || 0) !== amtRounded) continue;
    var curIsGeneric = clean_(cur.method).toLowerCase() === "split billing" ||
      /komponen pembayaran utama|digabung dari duplikat/i.test(clean_(cur.notes));
    var sameCatSameFb = cur.category === incomingCat &&
      (!clean_(cur.noFb) || !clean_(compInput.noFb) || clean_(cur.noFb).toLowerCase() === clean_(compInput.noFb).toLowerCase());
    if (curIsGeneric || sameCatSameFb) {
      upgradeIdx = u;
      break;
    }
  }

  if (upgradeIdx !== -1) {
    var prev = existing[upgradeIdx];
    var incomingIsGeneric = clean_(method).toLowerCase() === "split billing" ||
      /komponen pembayaran utama|digabung dari duplikat/i.test(clean_(compInput.notes));
    if (!incomingIsGeneric) {
      existing[upgradeIdx] = {
        splitId: prev.splitId,
        method: method,
        category: incomingCat,
        partnerProduct: partnerProduct || prev.partnerProduct || "",
        serviceLabel: clean_(compInput.serviceLabel) || prev.serviceLabel || "",
        noFb: clean_(compInput.noFb) || prev.noFb || "",
        amount: amtRounded,
        periodStart: clean_(compInput.periodStart) || prev.periodStart || "",
        periodEnd: clean_(compInput.periodEnd) || prev.periodEnd || "",
        status: clean_(compInput.status) || prev.status || "Active",
        notes: clean_(compInput.notes) || prev.notes || ""
      };
      var normUp = normalizePaymentSplitsArray_(existing, companyHint);
      ext.PAYMENT_SPLITS = normUp;
      var sumUp = buildCustomerPaymentSummary_({ COMPANY_NAME: companyHint }, ext);
      ext.PAYMENT_SCHEME = sumUp.scheme;
      return { ext: ext, added: false, upgraded: true, summary: sumUp };
    }
    return { ext: ext, added: false };
  }

  var maxIdx = 0;
  existing.forEach(function(s) {
    var m = clean_(s.splitId).match(/^SPL-(\d+)$/i);
    if (m) maxIdx = Math.max(maxIdx, parseInt(m[1], 10));
  });
  var nextId = "SPL-" + String(maxIdx + 1).padStart(2, "0");

  existing.push({
    splitId: nextId,
    method: method,
    category: isBarter ? "barter" : "fresh_money",
    partnerProduct: partnerProduct,
    serviceLabel: clean_(compInput.serviceLabel),
    noFb: clean_(compInput.noFb),
    amount: Math.round(amtNum),
    periodStart: clean_(compInput.periodStart),
    periodEnd: clean_(compInput.periodEnd),
    status: clean_(compInput.status) || "Active",
    notes: clean_(compInput.notes)
  });

  var normalized = normalizePaymentSplitsArray_(existing, companyHint);
  ext.PAYMENT_SPLITS = normalized;
  var summary = buildCustomerPaymentSummary_({ COMPANY_NAME: companyHint }, ext);
  ext.PAYMENT_SCHEME = summary.scheme;
  return { ext: ext, added: true, summary: summary };
}

/**
 * Ensures when a customer transitions from single billing row into split payment,
 * the master's original Fresh Money / primary component is also preserved as SPL-01
 * before appending the second component (SPL-02).
 */
function ensureMasterBaseSplitComponent_(masterCust, masterExt, incomingSplitInput) {
  var compHint = clean_(masterCust.COMPANY_NAME || masterCust.CUSTOMER_NAME);
  var ext = Object.assign({}, masterExt || {});
  var existing = normalizePaymentSplitsArray_(ext.PAYMENT_SPLITS, compHint);

  if (existing.length === 0) {
    var baseMrr = parseCurrencyNumber_(masterCust.MRR_AFTER_TAX || ext.HARGA_SETELAH_PPN || ext.HARGA_SEBELUM_PPN);
    if (baseMrr && baseMrr > 0) {
      var baseText = [masterCust.SERVICE_TYPE, masterCust.BANDWIDTH, masterCust.NOTES, ext.LAYANAN].filter(Boolean).join(" ");
      var baseMeta = detectPaymentComponentMeta_(baseText, compHint);
      var incMeta = detectPaymentComponentMeta_(
        [incomingSplitInput.method, incomingSplitInput.serviceLabel, incomingSplitInput.notes].filter(Boolean).join(" "),
        compHint
      );
      var baseMethod = baseMeta.hasExplicitKeyword
        ? baseMeta.method
        : (incMeta.category === "barter" ? "Fresh Money" : "Fresh Money");
      var rBase = appendPaymentSplitToExt_(ext, {
        method: baseMethod,
        partnerProduct: baseMeta.category === "barter" ? baseMeta.partnerProduct : "",
        serviceLabel: clean_(masterCust.SERVICE_TYPE || ext.LAYANAN) + (clean_(masterCust.BANDWIDTH) ? (" " + clean_(masterCust.BANDWIDTH)) : ""),
        noFb: clean_(ext.NO_FB),
        amount: baseMrr,
        periodStart: clean_(ext.TANGGAL_MASUK),
        periodEnd: clean_(ext.TANGGAL_KELUAR),
        status: clean_(masterCust.CUSTOMER_STATUS) || "Active",
        notes: "Komponen pembayaran utama"
      }, compHint);
      ext = rBase.ext;
    }
  }
  return appendPaymentSplitToExt_(ext, incomingSplitInput, compHint);
}

/**
 * Audits PELANGGAN_SITES across all active customers to find rows that were
 * erroneously imported into Multi-Site Bundling even though they represent
 * Split Payment components (Fresh Money + Semi Barter / Barter / Walanja)
 * on the EXACT SAME physical site.
 */
function auditSplitPaymentSitesInternal_() {
  var customers = (readObjects_(DB.CUSTOMERS) || []).filter(function(c) { return !isTrue_(c.IS_DELETED); });
  var custById = {};
  customers.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });

  var sitesByCust = {};
  (readObjects_(DB.SITES) || []).forEach(function(s) {
    if (isTrue_(s.IS_DELETED)) return;
    var cid = clean_(s.CUSTOMER_ID);
    if (!cid || !custById[cid]) return;
    if (!sitesByCust[cid]) sitesByCust[cid] = [];
    sitesByCust[cid].push(s);
  });

  var findings = [];
  var totalMisclassifiedSites = 0;

  Object.keys(sitesByCust).forEach(function(cid) {
    var list = sitesByCust[cid];
    if (list.length < 2) return;
    var cust = custById[cid];
    var compHint = clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME);

    // Group site rows by same physical site
    var visited = {};
    for (var i = 0; i < list.length; i++) {
      if (visited[i]) continue;
      var group = [list[i]];
      visited[i] = true;
      for (var j = i + 1; j < list.length; j++) {
        if (visited[j]) continue;
        if (isSamePhysicalSiteRecords_(list[i], list[j], compHint)) {
          group.push(list[j]);
          visited[j] = true;
        }
      }
      if (group.length < 2) continue;

      // Confirm this same-site cluster is a Split Payment case:
      // either contains explicit payment keywords (Fresh Money / Semi Barter / Barter / Walanja)
      // OR has differing prices on identical hardware/No.FB/address
      var anyKeyword = false;
      var distinctPrices = {};
      var splitPreview = [];
      group.forEach(function(row) {
        var blob = [row.SERVICE_NAME, row.TECH_SERVICE, row.NOTES, row.STATUS_REASON].filter(Boolean).join(" ");
        var meta = detectPaymentComponentMeta_(blob, compHint);
        if (meta.hasExplicitKeyword) anyKeyword = true;
        var priceNum = parseCurrencyNumber_(row.PRICE_EXC_PPN) || 0;
        if (priceNum > 0) distinctPrices[String(priceNum)] = true;
        splitPreview.push({
          siteRecordId: clean_(row.SITE_RECORD_ID),
          siteName: clean_(row.SITE_NAME),
          noFb: clean_(row.NO_FB),
          serviceName: clean_(row.SERVICE_NAME),
          bandwidth: clean_(row.BANDWIDTH),
          snOnu: clean_(row.SN_ONU),
          ipAddress: clean_(row.IP_ADDRESS),
          periodStart: clean_(row.START_DATE),
          periodEnd: clean_(row.END_DATE),
          priceExcPpn: formatRupiah_(row.PRICE_EXC_PPN),
          amount: priceNum,
          status: clean_(row.SITE_STATUS) || "Active",
          detectedMethod: meta.method,
          detectedPartnerProduct: meta.partnerProduct
        });
      });

      var isSplitCase = anyKeyword || Object.keys(distinctPrices).length >= 2;
      if (!isSplitCase) continue;

      totalMisclassifiedSites += group.length;
      findings.push({
        customerId: cid,
        externalId: normalizeExternalCustomerId_(cust.ID_PELANGGAN, parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {})),
        companyName: compHint,
        sourceSheet: clean_(cust.SOURCE_SHEET || cust.BRAND),
        siteName: clean_(group[0].SITE_NAME),
        noFb: clean_(group[0].NO_FB),
        ipAddress: clean_(group[0].IP_ADDRESS),
        snOnu: clean_(group[0].SN_ONU),
        totalRows: group.length,
        hasExplicitKeyword: anyKeyword,
        reason: anyKeyword
          ? "Terdeteksi skema Split Payment (Fresh Money / Barter) pada 1 site fisik yang sama — seharusnya masuk Skema Pembayaran, bukan Multi-Site Bundling."
          : "Terdapat " + group.length + " baris harga berbeda pada 1 site fisik/ONU/IP yang sama — indikasi Split Payment.",
        siteRecordIds: group.map(function(r) { return clean_(r.SITE_RECORD_ID); }),
        components: splitPreview
      });
    }
  });

  return {
    auditedAt: new Date().toISOString(),
    summary: {
      affectedCustomers: findings.length,
      misclassifiedSiteRows: totalMisclassifiedSites
    },
    groups: findings
  };
}

function migrateSplitPaymentSitesNoLock_(actor, targetCustomerId) {
  var audit = auditSplitPaymentSitesInternal_();
  var groups = targetCustomerId
    ? audit.groups.filter(function(g) { return g.customerId === clean_(targetCustomerId); })
    : audit.groups;
  if (groups.length === 0) {
    return { customersUpdated: 0, sitesMigrated: 0, splitsCreated: 0 };
  }

  var customers = readObjects_(DB.CUSTOMERS) || [];
  var custById = {};
  customers.forEach(function(c) { custById[clean_(c.CUSTOMER_ID)] = c; });

  var sites = readObjects_(DB.SITES) || [];
  var siteById = {};
  sites.forEach(function(s) { siteById[clean_(s.SITE_RECORD_ID)] = s; });

  var dirtyCustomers = {};
  var dirtySites = {};
  var now = new Date();
  var sitesMigrated = 0;
  var splitsCreated = 0;

  groups.forEach(function(grp) {
    var cust = custById[grp.customerId];
    if (!cust || isTrue_(cust.IS_DELETED)) return;
    var compHint = clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME);
    var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});

    grp.components.forEach(function(comp) {
      var addRes = appendPaymentSplitToExt_(ext, {
        method: comp.detectedMethod,
        partnerProduct: comp.detectedPartnerProduct,
        serviceLabel: comp.serviceName || (comp.bandwidth ? (comp.bandwidth + " · " + comp.siteName) : comp.siteName),
        noFb: comp.noFb,
        amount: comp.amount,
        periodStart: comp.periodStart,
        periodEnd: comp.periodEnd,
        status: comp.status,
        notes: "Dipindahkan dari " + comp.siteRecordId + " (Split Payment pada 1 site fisik)"
      }, compHint);
      ext = addRes.ext;
      if (addRes.added) splitsCreated++;

      var sObj = siteById[comp.siteRecordId];
      if (sObj && !isTrue_(sObj.IS_DELETED)) {
        sObj.IS_DELETED = true;
        sObj.STATUS_REASON = "Dipindahkan ke Skema Split Payment (1 site fisik — bukan Multi-Site Bundling)";
        sObj.UPDATED_AT = now;
        sObj.UPDATED_BY = actor;
        dirtySites[comp.siteRecordId] = sObj;
        sitesMigrated++;
      }
    });

    var paySum = buildCustomerPaymentSummary_(cust, ext);
    ext.PAYMENT_SCHEME = paySum.scheme;
    if (paySum.totalAmount > 0) {
      cust.MRR_AFTER_TAX = formatRupiah_(paySum.totalAmount);
      ext.HARGA_SETELAH_PPN = cust.MRR_AFTER_TAX;
    }
    if (!clean_(cust.SITE_NAME) && grp.siteName) cust.SITE_NAME = grp.siteName;
    if (!clean_(cust.IP_ADDRESS) && grp.ipAddress) cust.IP_ADDRESS = grp.ipAddress;
    if (!clean_(cust.SN_ONU) && grp.snOnu) cust.SN_ONU = grp.snOnu;

    cust.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);
    cust.UPDATED_AT = now;
    cust.UPDATED_BY = actor;
    dirtyCustomers[grp.customerId] = cust;
  });

  var dcList = Object.keys(dirtyCustomers).map(function(k) { return dirtyCustomers[k]; });
  var dsList = Object.keys(dirtySites).map(function(k) { return dirtySites[k]; });
  if (dcList.length) writeObjectsBatch_(DB.CUSTOMERS, dcList);
  if (dsList.length) writeObjectsBatch_(DB.SITES, dsList);

  if (dcList.length) {
    logAction_(actor, "SPLIT_PAYMENT_MIGRATE", "CUSTOMER", targetCustomerId || "ALL",
      "Memindahkan " + sitesMigrated + " baris Split Payment dari Bundling Sites ke Skema Pembayaran pada " + dcList.length + " pelanggan.");
  }

  return {
    customersUpdated: dcList.length,
    sitesMigrated: sitesMigrated,
    splitsCreated: splitsCreated
  };
}

function apiAuditSplitPaymentSites(sessionToken) {
  requireAuth_(sessionToken, "customer:view");
  return auditSplitPaymentSitesInternal_();
}

function apiMigrateSplitPaymentSites(sessionToken, customerId) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  return withLock_(function() {
    var res = migrateSplitPaymentSitesNoLock_(auth.actor, clean_(customerId));
    return Object.assign({
      success: true,
      message: res.sitesMigrated > 0
        ? ("Berhasil memindahkan " + res.sitesMigrated + " baris Split Payment keluar dari Multi-Site Bundling ke Skema Pembayaran pada " + res.customersUpdated + " pelanggan.")
        : "Tidak ada baris Split Payment yang salah masuk ke Multi-Site Bundling."
    }, res);
  });
}

function apiSaveCustomerPaymentSplit(sessionToken, payload) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  payload = payload || {};
  var cid = clean_(payload.customerId);
  if (!cid) throw new Error("CUSTOMER_ID wajib diisi.");

  return withLock_(function() {
    var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", cid);
    if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan tidak ditemukan.");
    if (!canUserAccessCustomer_(auth, cust)) throw new Error("Akses ditolak untuk pelanggan ini.");

    var compHint = clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME);
    var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});
    var existing = normalizePaymentSplitsArray_(ext.PAYMENT_SPLITS, compHint);

    var splitId = clean_(payload.splitId);
    var method = clean_(payload.method) || "Fresh Money";
    var isBarter = /barter|walanja|voucher|kompensasi|contra/i.test(method);
    var partnerProduct = clean_(payload.partnerProduct);
    var amtNum = parseCurrencyNumber_(payload.amount);
    if (amtNum === null || !isFinite(amtNum) || amtNum < 0) {
      throw new Error("Nominal pembayaran tidak valid.");
    }

    var record = {
      splitId: splitId,
      method: method,
      category: isBarter ? "barter" : "fresh_money",
      partnerProduct: isBarter ? partnerProduct : "",
      serviceLabel: clean_(payload.serviceLabel),
      noFb: clean_(payload.noFb),
      amount: Math.round(amtNum),
      periodStart: clean_(payload.periodStart),
      periodEnd: clean_(payload.periodEnd),
      status: clean_(payload.status) || "Active",
      notes: clean_(payload.notes)
    };

    var updated = false;
    if (splitId) {
      for (var i = 0; i < existing.length; i++) {
        if (existing[i].splitId === splitId) {
          existing[i] = record;
          updated = true;
          break;
        }
      }
    }
    if (!updated) {
      var maxIdx = 0;
      existing.forEach(function(s) {
        var m = clean_(s.splitId).match(/^SPL-(\d+)$/i);
        if (m) maxIdx = Math.max(maxIdx, parseInt(m[1], 10));
      });
      record.splitId = "SPL-" + String(maxIdx + 1).padStart(2, "0");
      existing.push(record);
    }

    var normalized = normalizePaymentSplitsArray_(existing, compHint);
    ext.PAYMENT_SPLITS = normalized;
    var summary = buildCustomerPaymentSummary_(cust, ext);
    ext.PAYMENT_SCHEME = summary.scheme;

    if (summary.totalAmount > 0) {
      cust.MRR_AFTER_TAX = formatRupiah_(summary.totalAmount);
      ext.HARGA_SETELAH_PPN = cust.MRR_AFTER_TAX;
    }
    cust.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);
    cust.UPDATED_AT = new Date();
    cust.UPDATED_BY = auth.actor;
    writeObject_(DB.CUSTOMERS, cust._row, cust);

    logAction_(auth.actor, updated ? "UPDATE" : "CREATE", "PAYMENT_SPLIT", cid,
      (updated ? "Memperbarui" : "Menambahkan") + " komponen Split Payment " + record.splitId + " (" +
      record.method + (record.partnerProduct ? " · " + record.partnerProduct : "") + " · " + formatRupiah_(record.amount) + ").");

    return {
      success: true,
      splitId: record.splitId,
      paymentSummary: summary,
      message: "Komponen skema pembayaran berhasil disimpan."
    };
  });
}

function apiDeleteCustomerPaymentSplit(sessionToken, customerId, splitId) {
  var auth = requireAuth_(sessionToken, "customer:edit");
  var cid = clean_(customerId);
  var sid = clean_(splitId);
  if (!cid || !sid) throw new Error("CUSTOMER_ID dan Split ID wajib diisi.");

  return withLock_(function() {
    var cust = findById_(DB.CUSTOMERS, "CUSTOMER_ID", cid);
    if (!cust || isTrue_(cust.IS_DELETED)) throw new Error("Pelanggan tidak ditemukan.");
    if (!canUserAccessCustomer_(auth, cust)) throw new Error("Akses ditolak untuk pelanggan ini.");

    var compHint = clean_(cust.COMPANY_NAME || cust.CUSTOMER_NAME);
    var ext = parseJsonSafe_(cust.EXTENDED_FIELDS_JSON, {});
    var existing = normalizePaymentSplitsArray_(ext.PAYMENT_SPLITS, compHint);
    var filtered = existing.filter(function(s) { return s.splitId !== sid; });
    if (filtered.length === existing.length) throw new Error("Komponen split payment tidak ditemukan.");

    var normalized = normalizePaymentSplitsArray_(filtered, compHint);
    ext.PAYMENT_SPLITS = normalized;
    var summary = buildCustomerPaymentSummary_(cust, ext);
    ext.PAYMENT_SCHEME = summary.scheme;
    if (summary.totalAmount > 0) {
      cust.MRR_AFTER_TAX = formatRupiah_(summary.totalAmount);
      ext.HARGA_SETELAH_PPN = cust.MRR_AFTER_TAX;
    }
    cust.EXTENDED_FIELDS_JSON = serializeExtendedFieldsCompact_(ext);
    cust.UPDATED_AT = new Date();
    cust.UPDATED_BY = auth.actor;
    writeObject_(DB.CUSTOMERS, cust._row, cust);

    logAction_(auth.actor, "DELETE", "PAYMENT_SPLIT", cid, "Menghapus komponen Split Payment " + sid + ".");
    return {
      success: true,
      paymentSummary: summary,
      message: "Komponen skema pembayaran berhasil dihapus."
    };
  });
}
