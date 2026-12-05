# 01_extract_cwb.R — Stage 1 of the parla_stats pipeline
#
# Context: Part of the strategy "granular stats DB instead of full corpus",
# described in intern/konzept.md (section "Datenpipeline").
#
# Extracts paragraph-level raw data from the CWB-indexed GermaParl2 corpus
# into data/raw/germaparl_extract.sqlite. Only base attributes available for
# ALL legislative periods are used (protocol_*, speaker_*, p_type), because the
# V2 annotations (rede_typ, interjection_*) end with LP 19.
#
# Output tables:
#   protocols  — one row per plenary protocol (session)
#   turns      — one row per speaker region (contiguous floor turn)
#   paragraphs — one row per <p>; counts for speech paragraphs, full text only
#                for stage paragraphs (interjections, applause, times)
#
# Usage: Rscript pipeline/01_extract_cwb.R [lp_from] [lp_to]
#        (default: 19 20; run with RENV_CONFIG_AUTOLOADER_ENABLED=FALSE)

Sys.setenv(CORPUS_REGISTRY = path.expand("~/.germaparl2v2/registry"))
suppressPackageStartupMessages({
  library(RcppCWB)
  library(data.table)
  library(DBI)
  library(RSQLite)
})

CORPUS <- "GERMAPARL2V2"
args <- commandArgs(trailingOnly = TRUE)
LPS <- if (length(args) >= 2) as.character(as.integer(args[1]):as.integer(args[2])) else c("19", "20")
OUT <- file.path("data", "raw", "germaparl_extract.sqlite")

s_size <- function(a) cl_attribute_size(CORPUS, attribute = a, attribute_type = "s")
s_str <- function(a, strucs) cl_struc2str(CORPUS, s_attribute = a, struc = strucs)
cpos_struc <- function(a, cpos) cl_cpos2struc(CORPUS, s_attribute = a, cpos = cpos)
regions <- function(a, strucs) get_region_matrix(CORPUS, s_attribute = a, strucs = strucs)

# --- Protocols in the requested LPs -------------------------------------------
n_prot <- s_size("protocol_lp")
prot_strucs <- 0:(n_prot - 1)
prot_lp <- s_str("protocol_lp", prot_strucs)
prot_strucs <- prot_strucs[prot_lp %in% LPS]
prot_reg <- regions("protocol_lp", prot_strucs)
protocols <- data.table(
  protocol_id = prot_strucs,
  lp = as.integer(s_str("protocol_lp", prot_strucs)),
  session_no = s_str("protocol_no", prot_strucs),
  date = s_str("protocol_date", prot_strucs),
  url = s_str("protocol_url", prot_strucs),
  cpos_start = prot_reg[, 1],
  cpos_end = prot_reg[, 2]
)
cat("Protocols:", nrow(protocols), "in LP", paste(LPS, collapse = ","), "\n")

cmin <- min(protocols$cpos_start)
cmax <- max(protocols$cpos_end)

# --- Token-level indicator vectors (word = non-punctuation, question mark) ----
cat("Decoding token classes for", cmax - cmin + 1, "tokens ...\n")
xpos_lex <- cl_id2str(CORPUS, p_attribute = "xpos", id = 0:(cl_lexicon_size(CORPUS, p_attribute = "xpos") - 1))
punct_ids <- which(startsWith(xpos_lex, "$")) - 1L
qm_id <- cl_str2id(CORPUS, p_attribute = "word", str = "?")

chunk <- 5e6
is_word <- integer(cmax - cmin + 1)
is_qm <- integer(cmax - cmin + 1)
for (from in seq(cmin, cmax, by = chunk)) {
  to <- min(from + chunk - 1, cmax)
  idx <- (from - cmin + 1):(to - cmin + 1)
  is_word[idx] <- as.integer(!(cl_cpos2id(CORPUS, p_attribute = "xpos", cpos = from:to) %in% punct_ids))
  is_qm[idx] <- as.integer(cl_cpos2id(CORPUS, p_attribute = "word", cpos = from:to) == qm_id)
}
cum_word <- c(0L, cumsum(is_word))
cum_qm <- c(0L, cumsum(is_qm))
range_sum <- function(cum, s, e) cum[e - cmin + 2] - cum[s - cmin + 1]

# --- Paragraphs ---------------------------------------------------------------
p_first <- cpos_struc("p", cmin)
p_last <- cpos_struc("p", cmax)
p_strucs <- p_first:p_last
p_reg <- regions("p", p_strucs)
paragraphs <- data.table(
  p_id = p_strucs,
  cpos_start = p_reg[, 1],
  cpos_end = p_reg[, 2],
  p_type = s_str("p_type", p_strucs)
)
paragraphs[, protocol_id := cpos_struc("protocol_lp", cpos_start)]
paragraphs[, turn_id := cpos_struc("speaker", cpos_start)]
paragraphs[, n_tokens := cpos_end - cpos_start + 1L]
paragraphs[, n_words := range_sum(cum_word, cpos_start, cpos_end)]
paragraphs[, n_questions := range_sum(cum_qm, cpos_start, cpos_end)]
cat("Paragraphs:", nrow(paragraphs), "\n")

# --- Turns (speaker regions) --------------------------------------------------
turn_ids <- sort(unique(paragraphs$turn_id[paragraphs$turn_id >= 0]))
t_reg <- regions("speaker", turn_ids)
turns <- data.table(
  turn_id = turn_ids,
  cpos_start = t_reg[, 1],
  cpos_end = t_reg[, 2],
  speaker_name = s_str("speaker_name", turn_ids),
  speaker_who = s_str("speaker_who", turn_ids),
  parlgroup = s_str("speaker_parlgroup", turn_ids),
  party = s_str("speaker_party", turn_ids),
  role = s_str("speaker_role", turn_ids)
)
turns[, protocol_id := cpos_struc("protocol_lp", cpos_start)]
cat("Turns:", nrow(turns), "\n")

# --- Text: stage paragraphs (interjections, applause, session times) and all
# paragraphs of presidency turns (floor-giving phrases for speech segmentation).
# Regular speech text is NOT stored — the stats DB only needs counts.
pres_turns <- turns$turn_id[turns$role == "presidency"]
stage_idx <- which(paragraphs$p_type == "stage" | paragraphs$turn_id %in% pres_turns)
stage_cpos <- unlist(lapply(stage_idx, function(i) paragraphs$cpos_start[i]:paragraphs$cpos_end[i]))
stage_words <- cl_cpos2str(CORPUS, p_attribute = "word", cpos = stage_cpos)
stage_group <- rep(stage_idx, paragraphs$n_tokens[stage_idx])
stage_text <- vapply(split(stage_words, stage_group), paste, character(1), collapse = " ")
paragraphs[, text := NA_character_]
paragraphs[as.integer(names(stage_text)), text := stage_text]
cat("Paragraphs with text:", length(stage_text), "\n")

# --- Write --------------------------------------------------------------------
dir.create(dirname(OUT), showWarnings = FALSE, recursive = TRUE)
if (file.exists(OUT)) file.remove(OUT)
con <- dbConnect(SQLite(), OUT)
dbWriteTable(con, "protocols", protocols)
dbWriteTable(con, "turns", turns)
dbWriteTable(con, "paragraphs", paragraphs)
dbWriteTable(con, "meta", data.table(
  name = c("corpus", "lps", "extracted_at"),
  value = c(CORPUS, paste(LPS, collapse = ","), format(Sys.time(), "%Y-%m-%dT%H:%M:%S"))
))
dbDisconnect(con)
cat("Written:", OUT, round(file.size(OUT) / 1e6, 1), "MB\n")
