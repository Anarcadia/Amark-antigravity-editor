# Refined Translation Five-Step Workflow (`amark-translate`)

Read and execute every phase below inside the isolated run folder `{base_dir}/.amark-translate-runs/{source_basename}-{YYYYMMDD-HHMMSS}/` (`{run_dir}`).

---

## Phase 1: Deep Source Analysis (`01-analysis.md`)

Read the source Markdown thoroughly and write `{run_dir}/01-analysis.md` covering:

### 1.1 Content & Structure Summary
- Core thesis / narrative arc (2–3 sentences)
- Domain & register (engineering essay, founder memo, academic paper, cultural critique, tutorial, etc.)
- Section-by-section map

### 1.2 Author Voice & Target Style Alignment
- Original author's voice (sentence rhythm, dry humor, authority, warmth, rhetorical patterns)
- Concrete plan for rendering this voice under the user's chosen `style_preset`

### 1.3 Document Glossary
- Extract domain terms, proper nouns, recurring metaphors, and product/person names from the source
- Merge with Amark custom glossary + optional user `EXTEND.md` glossary + `glossary-en-zh.md`
- Output final `Source Term → 中文定名 (Notes)` table

### 1.4 Comprehension & Expression Challenges
- Identify knotty long sentences, cultural allusions, puns, idioms, or ambiguous referents
- Decide the exact Chinese restructuring or `（**解释**）` annotation strategy before drafting

---

## Phase 2: Shared Prompt Assembly (`02-prompt.md`)

Compose `{run_dir}/02-prompt.md` using `subagent-prompt-template.md`, inlining:
- Target language (`简体中文`) and full specification of the selected `style_preset`
- Author voice & background summary from `01-analysis.md`
- Complete merged glossary table
- Specific passage-level solutions from §1.4

---

## Phase 3: Draft Translation (`03-draft.md`)

- **Short / Medium Document (`< 4000` words/units)**:
  Translate directly following `02-prompt.md` and write `{run_dir}/03-draft.md` (preserving translated YAML frontmatter if the source had frontmatter).
- **Long Document (`>= 4000` words/units)**:
  1. Run pure-Node chunker:
     `node "<skill_dir>/../../bin/chunk.mjs" "<source_file>" --max-words 5000 --output-dir "<run_dir>"`
  2. Spawn parallel `self` subagents (`invoke_subagent`) — one per `chunk-NN.md` — instructing each to read `{run_dir}/02-prompt.md` and write `{run_dir}/chunks/chunk-NN-draft.md`.
  3. Once all subagents finish, translate `chunks/frontmatter.md` (if present, renaming `url` → `sourceUrl` and preserving `sourceTitle`), concatenate all `chunk-NN-draft.md` in order with `\n\n`, and write `{run_dir}/03-draft.md`.

---

## Phase 4: Critical Review (`04-critique.md`)

Compare `{run_dir}/03-draft.md` side-by-side against the source text across five dimensions and write actionable findings to `{run_dir}/04-critique.md`:

1. **Accuracy & Completeness**: Any omitted clauses, flipped negations, softened qualifiers, mistranslated numbers/idioms, or over-translated code identifiers?
2. **Anti-Translationese (去翻译腔)**: Any stiff calques ("这被认为是……", "进行……的操作", stacked `的` modifiers, unnatural pronouns "它/他们")?
3. **Style Fidelity**: Does every section genuinely read in the selected `style_preset`?
4. **Terminology & Cross-Chunk Consistency**: Are terms, titles, and tone uniform from start to finish?
5. **Markdown Structural Integrity**: Are headings, links, images, fenced code blocks, tables, and bold/italic markers intact?

List every concrete issue with original quote, current draft, problem category, and improved phrasing.

---

## Phase 5: Revision & Native Polish (`05-revision.md` → Final Output)

1. Apply every fix from `04-critique.md` systematically into `{run_dir}/05-revision.md`.
2. **Zero-Source Native Read-Through (终审母语润色)**:
   Set the English/foreign source aside and read `05-revision.md` aloud purely as an original Chinese piece:
   - Smooth abrupt paragraph transitions and stiff conjunctions;
   - Vary sentence length and cadence so paragraphs breathe naturally;
   - Verify no meaning drifted during polish and all Markdown syntax remains lossless.
3. Deliver the final polished text strictly via `amark_edit` (`overwrite`, passing `expectedRevision`) or `write_file` + `amark_open` (`new_file`), then move `{run_dir}` to Trash (`/usr/bin/trash` on macOS) without touching any standalone `*-translate/` folder.
