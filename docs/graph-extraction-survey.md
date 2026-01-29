# Graph Extraction Approaches for Code Analysis — Paper Survey & Feasibility Report

## Summary of Approaches from Literature

Each paper uses a different graph extraction strategy. Here are the **5 distinct approaches** found, ordered from simplest to most comprehensive.

---

## Approach 1: Pure AST Graph (Hoppity — Dinella et al., ICLR 2020)

**What they extract:** Raw AST parsed into a graph. Each AST node becomes a graph node. Parent-child relationships become edges.

**Graph structure:**
- **Nodes**: Every AST node (identifiers, literals, statements, expressions, operators)
- **Edges**: AST parent→child edges only
- **Node features**: Node type + token value
- **Edge types**: Single type (AST structural)

**How they build it:**
- Use SHIFT AST parser (JSON AST for JavaScript)
- `fast-json-patch` for diffing AST_buggy vs AST_fixed
- Nodes limited to <500 per AST for tractability

**Graph embedding:** Multi-graph GNN with 4 layers + pointer mechanism for localization. Different edge-type parameterizations tested (multi-edge, code2inv, single-edge).

**Strengths:** Simple, language-independent (any language with JSON AST works). Captures hierarchical code structure.

**Weaknesses:** No semantic edges (no data flow, no control flow). Only syntactic structure. Accuracy inversely correlated with AST size.

**Relevance to us:** Our ts-morph parser already produces AST. This is the **minimum viable graph** — we could start here.

---

## Approach 2: Program Graph with Heterogeneous Edges (Allamanis, 2022 — Survey/Framework)

**What they extract:** A "program graph" combining multiple edge types over AST nodes.

**Graph structure:**
- **Nodes**: All AST nodes (syntax nodes + token/symbol nodes)
- **Edges (heterogeneous):**
  - AST edges (parent→child)
  - NextToken edges (sequential token order)
  - LastRead/LastWrite edges (data flow)
  - ComputedFrom edges (expression dependencies)
  - ReturnsTo edges (function return flow)
  - FormalArgName edges (parameter binding)
  - **Plus inverse edges** for all of the above (bidirectional)
- **Node features**: Subtokenized identifier embeddings (e.g., "maxLen" → ["max", "len"] → sum-pooled embedding). Syntax nodes use node-type embedding.

**How they build it:**
- Standard compiler frontend for AST
- Additional passes to compute data flow edges (LastRead, LastWrite, ComputedFrom)
- NextToken edges from lexical token order
- All edges have inverse counterparts

**Graph embedding:** GGNN (Gated Graph Neural Network) with 8 layers on directed heterogeneous graph. Node embeddings used for downstream tasks (variable misuse detection, type inference).

**Strengths:** Rich multi-relational graph. Captures both syntax AND data flow. Proven for variable misuse detection and type inference.

**Weaknesses:** Requires compiler-level analysis for data flow edges. More complex to extract than pure AST.

**Relevance to us:** This is the **gold standard framework**. Our AGE graph already has some of these edge types (imports, renders, contains). We'd need to add data flow edges.

---

## Approach 3: Code Property Graph / CPG (Tailor — Liu et al., ICSE 2023)

**What they extract:** A unified Code Property Graph combining AST + CFG + DFG.

**Graph structure:**
- **Nodes**: AST nodes attributed with type and token
- **Edge types (3 categories):**
  1. **AST edges**: Syntactic parent→child (hierarchical structure)
  2. **CFG edges**: Control flow (execution order between statements). Includes intra-procedural + inter-procedural (caller→callee via invocation/return edges). 9 control transfer types: if, switch, while, do-while, for, try-catch, break, continue, goto.
  3. **DFG edges**: Data flow (variable def→use chains). Tracks reaching definitions to discover connections between variable definitions and uses.

**How they build it:**
1. Extract AST using **tree-sitter** parser
2. Identify CFG: traverse AST for control structures, add edges for execution order and control transfers. For inter-procedural: enumerate callers (Invocation nodes) → match to callee declarations → create invocation/return edges.
3. Identify DFG: determine variables defined/used per statement → calculate reaching definitions → form use-def chains as data-flow edges.
4. Unify: `G_cpg = (V_ast, E_ast ∪ E_cfg ∪ E_dfg)`

**Node feature initialization:**
- Pre-order traversal of CPG following AST edges → collect type/token symbols as corpus
- word2vec on corpus → project all symbols to d-dimensional space
- Each node = concatenation of type_embedding ∥ token_embedding
- Inner nodes without tokens get empty token embedding padding

**Graph embedding (CPGNN):**
- Embedding propagation: L iterations, each aggregating neighbor info with learnable transformation matrix + LeakyReLU (simpler than GGNN — no GRU needed)
- Embedding aggregation: concatenate all L iteration outputs per node
- Final code representation: average pooling over all node embeddings
- Complexity: O(L × |E_cpg| × d²) — linear in graph size

**Strengths:** Most complete code representation. Captures syntax + control flow + data flow. tree-sitter parser is fast and multi-language. CPGNN is simpler than GGNN (no GRU, just matrix multiplication + LeakyReLU).

**Weaknesses:** CFG/DFG extraction requires significant implementation (7,020 lines of Python for CPG building in their implementation). Inter-procedural analysis adds complexity.

**Relevance to us:** This is the **most applicable approach**. tree-sitter could complement ts-morph. CPG gives the richest graph for GNN embeddings.

---

## Approach 4: Code Property Graph + Enriched Semantics (GraphSPD — Wang et al., IEEE S&P 2023)

**What they extract:** A "PatchCPG" — Code Property Graph extended with patch-specific semantics.

**Graph structure:**
- **Nodes**: Statement-level nodes (not individual AST tokens)
- **Edge types (5 subgraphs, each a convolution channel):**
  1. Pre-patch subgraph (code before change)
  2. Post-patch subgraph (code after change)
  3. Control dependency subgraph (CDG edges)
  4. Data dependency subgraph (DDG edges)
  5. Abstract syntax tree subgraph (AST edges)
- Each edge can have multiple attributes (pre/post + CDG + DDG + AST)

**How they build it:**
1. Use **Joern** tool to produce separate CPGs for pre-patch and post-patch code
2. Extend Joern with Scala scripts to merge graphs into PatchCPG
3. Python scripts for program slicing (control/data dependency analysis)
4. **clang 6.0.0** for C/C++ tokenization and token type identification
5. Node embedding: token embeddings from clang tokenizer

**Graph embedding (PatchGNN):**
- Multi-attributed graph convolution: each subgraph is a separate convolution channel
- 3 convolutional layers, dimension halving at each layer (100→50→25→12)
- First layer: concatenation aggregation. Layers 2-3: mean aggregation
- Final: global mean pooling → dropout → 3-layer perceptron → softmax

**Context scoping:** Program slicing with N iterations. N=1 (direct context only) gives best results. N=∞ introduces too much noise and drops accuracy by 3.5%.

**Strengths:** Multi-attributed edges allow different relationship types to be learned independently. Program slicing controls noise. Practical: 8ms inference per graph.

**Weaknesses:** Patch-specific (pre/post code). Depends on Joern (C/C++ focused). Statement-level granularity loses fine-grained AST detail.

**Relevance to us:** The **multi-attributed convolution** idea is valuable — we could treat our different edge types (imports, renders, contains, uses_hook) as separate convolution channels. The program slicing insight (N=1 is optimal) suggests we should limit graph neighborhood scope.

---

## Approach 5: CPG + CodeLM Fusion (Vul-LMGNNs — Liu et al., Information Fusion 2025)

**What they extract:** Code Property Graph with CodeLM-initialized node embeddings.

**Graph structure:**
- **Nodes**: CPG nodes (variables, function calls, statements)
- **Edge types:**
  - AST edges (blue — syntactic hierarchy)
  - CFG edges (red — execution order)
  - PDG/DDG edges (purple — data dependencies, e.g., `D_argv` from definition to use)
- CPG generated using standard tools

**Node feature initialization (key innovation):**
1. Decompose function into statement sets C = {c₁, c₂, ..., cₙ}, each mapped to a CPG node
2. Tokenize each statement using CodeBERT's BPE tokenizer
3. Initialize embedding layer weights using **fine-tuned CodeBERT** word embeddings
4. Use label encoding for node type embeddings
5. Final node representation = concat(CodeBERT_content_embedding, node_type_embedding)
6. Remove code properties from non-leaf CPG nodes (redundant with leaf nodes)

**Graph embedding (GGNN + Online Knowledge Distillation):**
- Gated GNN with GRU units at each node
- Online KD: Two student GGNNs trained alternately. Layer i of student 1 aligns with layer i+1 of student 2 → cross-layer structural information propagation
- Joint training: CodeLM parameters updated alongside GGNN (implicit stage)
- Linear interpolation of CodeLM and GGNN predictions (explicit stage, λ parameter)

**Results:** GGNN outperforms GCN, GAT, and all GraphSAGE variants. 2 student models optimal for KD. Fine-tuned CodeBERT > base CodeBERT for node initialization.

**Strengths:** Best-in-class results. Combines structural (GNN) + semantic (CodeLM) understanding. Cross-layer KD solves GNN's single-layer propagation limit.

**Weaknesses:** Most complex. Requires fine-tuning CodeBERT + training dual GGNNs. GPU-intensive (NVIDIA A100).

**Relevance to us:** The **CodeLM node initialization** idea is directly applicable — we already have nomic-embed-text embeddings. We could use those as initial node features for GNN, achieving a simpler version of this fusion.

---

## Comparison Matrix

| Aspect | Hoppity | Allamanis | Tailor (CPG) | GraphSPD | Vul-LMGNNs |
|--------|---------|-----------|--------------|----------|-------------|
| **Parser** | SHIFT AST | Compiler frontend | tree-sitter | Joern + clang | Standard CPG tools |
| **Node granularity** | AST node | AST node | AST node | Statement | Statement/AST node |
| **Edge types** | 1 (AST) | 6+ (AST, data flow, token order) | 3 (AST, CFG, DFG) | 5 subgraphs | 3 (AST, CFG, PDG) |
| **Node features** | Type + value | Subtokenized embeddings | word2vec(type∥token) | Token embeddings | CodeBERT + type label |
| **GNN architecture** | Multi-graph GNN | GGNN (8 layers) | CPGNN (LeakyReLU, no GRU) | Multi-attributed GCN | GGNN + online KD |
| **Implementation effort** | Low | Medium | High (7K LoC Python) | High (5K LoC Scala+Python) | Very High |
| **Language support** | Any (JSON AST) | Any (with compiler) | C, Java (tree-sitter) | C/C++ (Joern) | C/C++ |

---

## Recommendation for Our System

### What we already have
- ts-morph AST parsing → components, functions, hooks, imports, exports
- AGE graph with: file_node, component_node, function_node + imports/renders/contains/uses_hook edges
- nomic-embed-text 768-dim embeddings for each entity

### What we should build (phased)

**Phase 0 — Fix parser quality** (prerequisite, as discussed)
- Fix arrow function / HOC detection gaps
- Build extraction validation tooling

**Phase 1 — Enrich graph with data flow edges** (Allamanis + Tailor approach)
- Add NextToken edges (sequential code order — trivial from AST)
- Add DFG edges via ts-morph: variable declarations → usages (reaching definitions)
- Add CFG-lite edges: function call edges (which function calls which)
- Store as new edge types in AGE graph

**Phase 2 — GNN with existing embeddings as node features** (Vul-LMGNNs insight)
- Use nomic-embed-text vectors as initial node features (like CodeBERT initialization)
- CPGNN architecture (Tailor — simpler than GGNN, no GRU needed)
- Self-supervised training via link prediction (no labels)
- Output: structurally-aware embeddings stored in pgvector

**Phase 3 — Multi-channel convolution** (GraphSPD insight)
- Treat each edge type as separate convolution channel
- imports channel, renders channel, calls channel, data-flow channel
- Allows GNN to learn different relationship semantics independently

### Key architectural decisions
1. **Parser**: Keep ts-morph (already invested), add tree-sitter for CFG/DFG extraction if ts-morph proves insufficient
2. **GNN model**: CPGNN (Tailor) — simplest effective architecture (LeakyReLU + matrix mult, no GRU)
3. **Node features**: nomic-embed-text embeddings (already computed) — this is our "CodeBERT equivalent"
4. **Graph scope**: Limit to N=1 neighborhood context per GraphSPD findings (direct dependencies only)
5. **Training**: Self-supervised link prediction first, labeled bug data later
