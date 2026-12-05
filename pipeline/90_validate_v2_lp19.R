# 90_validate_v2_lp19.R — validation helper (not part of the build)
#
# Context: Validates the speech segmentation heuristics of
# pipeline/02_build_stats_db.py against the V2 annotation (rede_typ), which
# exists only up to LP 19. See intern/konzept.md, section "Validierung".
# Output: data/raw/v2_lp19_rede_typ.csv (unique speeches per rede_typ, role, protocol)

Sys.setenv(CORPUS_REGISTRY = path.expand("~/.germaparl2v2/registry"))
suppressPackageStartupMessages({ library(RcppCWB); library(data.table) })
C <- "GERMAPARL2V2"
n <- cl_attribute_size(C, attribute = "rede_typ", attribute_type = "s")
reg <- get_region_matrix(C, s_attribute = "rede_typ", strucs = 0:(n - 1))
lp <- cl_struc2str(C, s_attribute = "protocol_lp", struc = cl_cpos2struc(C, s_attribute = "protocol_lp", cpos = reg[, 1]))
dt <- data.table(
  rede_typ = cl_struc2str(C, s_attribute = "rede_typ", struc = 0:(n - 1)),
  role = cl_struc2str(C, s_attribute = "speaker_role", struc = cl_cpos2struc(C, s_attribute = "speaker_role", cpos = reg[, 1])),
  protocol_id = cl_cpos2struc(C, s_attribute = "protocol_lp", cpos = reg[, 1]),
  agenda_struc = cl_cpos2struc(C, s_attribute = "agenda_item_what", cpos = reg[, 1]),
  rede_id = cl_struc2str(C, s_attribute = "rede_id", struc = 0:(n - 1)),
  lp = lp
)[lp == "19"]
# V2 splits one speech into several regions (one per turn); regions of the same
# speech share rede_id within an agenda item -> count unique speeches
dt[, speech_key := ifelse(rede_typ == "presidency_moderation", NA_character_,
                          paste(protocol_id, agenda_struc, rede_id, rede_typ))]
out <- dt[!is.na(speech_key), .(N = uniqueN(speech_key)), by = .(rede_typ, role, protocol_id)]
fwrite(out, "data/raw/v2_lp19_rede_typ.csv")
print(dt[, .N, by = .(rede_typ)][order(-N)])
print(dcast(dt[role != "presidency", .N, by = .(rede_typ, role)], rede_typ ~ role, value.var = "N", fill = 0))
