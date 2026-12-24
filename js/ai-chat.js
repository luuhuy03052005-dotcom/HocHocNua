(function () {
  'use strict';

  const SWTApp = (window.SWTApp = window.SWTApp || {});
  const STORAGE_KEY = 'hoctap123_ai_chat_v1';
  const DEFAULT_MODEL = 'gemini-flash-lite-latest';
  const PRESET_MODELS = [
    'gemini-flash-lite-latest',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro'
  ];
  const MAX_THREADS = 60;
  const MAX_MESSAGES = 40;
  const MAX_HISTORY_SENT = 12;
  const MIN_W = 285;
  const MIN_H = 290;
  const DEFAULT_W = 370;
  const DEFAULT_H = 500;

  let zCursor = 961;
  SWTApp.floatingZ = function floatingZ(which) {
    zCursor += 2;
    if (zCursor > 1020) {
      zCursor = 961;
      const other = which === 'ai' ? 'notes' : 'ai';
      SWTApp[other]?.setZIndex?.(959);
    }
    SWTApp[which]?.setZIndex?.(zCursor);
  };

  let state = createDefaultState();
  let currentCtx = { source: 'free', question: null, status: 'free', courseCode: 'SWT301', courseTitle: 'SWT301' };
  let activeThreadKey = '';
  let viewMode = 'chat'; // 'chat' | 'settings' | 'history'
  let revealOnceForThread = false;
  let activeAbort = null;
  let initialized = false;

  const dom = {};

  function createDefaultState() {
    return {
      apiKey: '',
      model: DEFAULT_MODEL,
      customModel: '',
      hintFirst: true,
      isOpen: false,
      bubblePos: null,
      panelRect: null,
      threads: {}
    };
  }

  function clamp(val, min, max) {
    return Math.min(Math.max(val, min), Math.max(min, max));
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeModelId(raw) {
    return String(raw || '').trim().replace(/^models\//, '').replace(/[^a-zA-Z0-9._-]/g, '');
  }

  function resolveModelId(st) {
    const src = st || state;
    if (src.model === 'custom') {
      return sanitizeModelId(src.customModel) || DEFAULT_MODEL;
    }
    return sanitizeModelId(src.model) || DEFAULT_MODEL;
  }

  function pruneThreads(threadsObj) {
    const src = threadsObj && typeof threadsObj === 'object' ? threadsObj : {};
    const entries = Object.entries(src).filter(([, t]) => t && Array.isArray(t.messages));
    entries.forEach(([, t]) => {
      if (t.messages.length > MAX_MESSAGES) {
        t.messages = t.messages.slice(-MAX_MESSAGES);
      }
    });
    if (entries.length > MAX_THREADS) {
      entries.sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0));
      const kept = {};
      entries.slice(0, MAX_THREADS).forEach(([k, v]) => { kept[k] = v; });
      return kept;
    }
    const clean = {};
    entries.forEach(([k, v]) => { clean[k] = v; });
    return clean;
  }

  function loadState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      state.apiKey = String(parsed.apiKey || '').trim();
      const m = String(parsed.model || DEFAULT_MODEL);
      state.model = m === 'custom' || PRESET_MODELS.includes(m) ? m : DEFAULT_MODEL;
      state.customModel = String(parsed.customModel || '').trim();
      state.hintFirst = parsed.hintFirst !== false;
      state.isOpen = Boolean(parsed.isOpen);
      state.bubblePos = parsed.bubblePos && typeof parsed.bubblePos.x === 'number' ? parsed.bubblePos : null;
      state.panelRect = parsed.panelRect && typeof parsed.panelRect.w === 'number' ? parsed.panelRect : null;
      state.threads = pruneThreads(parsed.threads);
    } catch (_) {}
  }

  function saveState() {
    try {
      state.threads = pruneThreads(state.threads);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function getActiveCourseMeta() {
    const c = SWTApp.app?.getCourse?.() || { id: 'SWT301', code: 'SWT301', subtitle: 'SWT301' };
    return {
      courseId: String(c.id || c.code || 'SWT301'),
      courseCode: String(c.code || c.id || 'SWT301'),
      courseTitle: String(c.subtitle || c.code || 'Môn học')
    };
  }

  function getActiveTabId() {
    const active = document.querySelector('.tabs-bar [role="tab"][aria-selected="true"]');
    return active?.id || 'tab-practice';
  }

  function resolveCurrentContext() {
    const meta = getActiveCourseMeta();
    const tabId = getActiveTabId();
    let ctx = null;
    if (tabId === 'tab-practice' || tabId === 'tab-flashcard') {
      ctx = SWTApp.practice?.getActiveContext?.(tabId) || null;
    } else if (tabId === 'tab-exam') {
      ctx = SWTApp.exam?.getActiveContext?.() || null;
    }
    if (!ctx || !ctx.question) {
      return {
        source: 'free',
        question: null,
        status: 'free',
        selectedKeys: [],
        graded: false,
        flipped: false,
        ...meta
      };
    }
    return {
      source: ctx.source || 'practice',
      question: ctx.question,
      status: ctx.status || 'unanswered',
      selectedKeys: Array.isArray(ctx.selectedKeys) ? ctx.selectedKeys : [],
      graded: Boolean(ctx.graded),
      wasRevealed: Boolean(ctx.wasRevealed),
      lastCorrect: Boolean(ctx.lastCorrect),
      isRight: Boolean(ctx.isRight),
      flipped: Boolean(ctx.flipped),
      flagged: Boolean(ctx.flagged),
      examIndex: ctx.examIndex || null,
      examTotal: ctx.examTotal || null,
      ...meta
    };
  }

  function getThreadKey(ctx) {
    const c = ctx || currentCtx;
    if (c.question && c.question.id != null) {
      return c.courseId + ':' + String(c.question.id);
    }
    return c.courseId + ':free';
  }

  function getThreadLabel(ctx) {
    const c = ctx || currentCtx;
    if (c.question && c.question.id != null) {
      const preview = String(c.question.question || '').replace(/```[\s\S]*?```/g, '[Code]').replace(/\s+/g, ' ').trim();
      return '#' + c.question.id + ' · ' + preview.slice(0, 38) + (preview.length > 38 ? '…' : '');
    }
    return 'Hỏi tự do • ' + c.courseCode;
  }

  function ensureThread(key, ctx) {
    if (!state.threads[key]) {
      state.threads[key] = {
        label: getThreadLabel(ctx),
        courseId: ctx.courseId,
        courseCode: ctx.courseCode,
        questionId: ctx.question ? ctx.question.id : null,
        updatedAt: Date.now(),
        messages: []
      };
    } else if (ctx) {
      state.threads[key].label = getThreadLabel(ctx);
      state.threads[key].courseId = ctx.courseId;
      state.threads[key].courseCode = ctx.courseCode;
    }
    return state.threads[key];
  }

  function getStatusMeta(ctx) {
    if (!ctx || !ctx.question) {
      return {
        badgeText: 'Hỏi tự do • ' + (ctx?.courseCode || 'Môn'),
        badgeClass: 'is-free',
        dotColor: 'var(--color-accent)'
      };
    }
    const prefix = '#' + ctx.question.id + ' • ';
    switch (ctx.status) {
      case 'correct':
        return { badgeText: prefix + 'Đúng', badgeClass: 'is-correct', dotColor: 'var(--color-success)' };
      case 'wrong':
        return { badgeText: prefix + 'Sai', badgeClass: 'is-wrong', dotColor: 'var(--color-danger)' };
      case 'flipped':
        return { badgeText: prefix + 'Đã lật', badgeClass: 'is-flipped', dotColor: 'var(--color-warning)' };
      case 'selected':
        return { badgeText: prefix + 'Đang chọn', badgeClass: 'is-selected', dotColor: 'var(--color-accent)' };
      case 'exam':
        return { badgeText: prefix + 'Đang thi', badgeClass: 'is-selected', dotColor: 'var(--color-accent)' };
      default:
        return { badgeText: prefix + 'Chưa làm', badgeClass: 'is-unanswered', dotColor: 'var(--text-muted)' };
    }
  }

  function questionHasCode(q) {
    if (!q) return false;
    const blob = String(q.question || '') + ' ' + (q.options || []).map((o) => o.text || '').join(' ');
    return /```|\b(?:function|class|SELECT|INSERT|UPDATE|DELETE|doGet|doPost|doStartTag|HttpServlet|if\s*\(|for\s*\(|while\s*\()/i.test(blob);
  }

  function buildQuickSuggestions(ctx, hintFirstEnabled) {
    const c = ctx || currentCtx;
    const hintMode = typeof hintFirstEnabled === 'boolean' ? hintFirstEnabled : state.hintFirst;
    const suggestions = [];

    if (!c || !c.question) {
      const code = c?.courseCode || 'môn này';
      return [
        { label: 'Tóm tắt trọng tâm ' + code, prompt: 'Hãy tóm tắt ngắn gọn các phần kiến thức trọng tâm dễ ra thi nhất của môn ' + code + '.', allowReveal: false },
        { label: 'Cặp khái niệm dễ nhầm?', prompt: 'Trong môn ' + code + ', những cặp khái niệm nào dễ nhầm nhất? So sánh ngắn gọn bằng gạch đầu dòng.', allowReveal: false },
        { label: 'Cho 1 câu ôn tập nhanh', prompt: 'Hãy ra cho mình 1 câu trắc nghiệm nhanh 4 lựa chọn (A/B/C/D) thuộc môn ' + code + ' để mình tự luyện (khoan đưa đáp án).', allowReveal: false }
      ];
    }

    const q = c.question;
    if (c.status === 'wrong') {
      suggestions.push(
        { label: 'Vì sao mình chọn sai?', prompt: 'Vì sao đáp án mình vừa chọn bị sai? Giải thích ngắn gọn, dễ hiểu giúp mình.', allowReveal: true },
        { label: 'Giải thích đáp án đúng', prompt: 'Giải thích ngắn gọn, dễ hiểu vì sao đáp án đúng là chính xác.', allowReveal: true },
        { label: 'Mẹo nhớ để khỏi sai lại', prompt: 'Cho mình 1 mẹo nhớ nhanh hoặc từ khóa nhận diện để lần sau gặp lại câu này không sai nữa.', allowReveal: true },
        { label: 'Phân biệt đáp án dễ nhầm', prompt: 'Phân biệt ngắn gọn các lựa chọn dễ gây nhầm lẫn nhất trong câu này.', allowReveal: true }
      );
    } else if (c.status === 'correct' || c.status === 'flipped') {
      suggestions.push(
        { label: 'Tóm tắt bản chất trong 3 dòng', prompt: 'Tóm tắt bản chất kiến thức của câu này trong đúng 3 dòng ngắn dễ nhớ.', allowReveal: true },
        { label: 'Mẹo nhận diện nhanh khi thi', prompt: 'Cho mình mẹo nhìn từ khóa đề bài để chốt nhanh đáp án câu này khi đi thi.', allowReveal: true },
        { label: 'Vì sao các đáp án khác sai?', prompt: 'Vì sao các phương án còn lại sai? So sánh thật ngắn gọn giúp mình.', allowReveal: true },
        { label: 'Cho 1 ví dụ thực tế dễ nhớ', prompt: 'Cho mình 1 ví dụ thực tế ngắn gọn minh họa kiến thức của câu này.', allowReveal: true }
      );
    } else {
      if (hintMode && !c.graded) {
        suggestions.push(
          { label: 'Gợi ý tư duy (không lộ đáp án)', prompt: 'Gợi ý cho mình hướng tư duy và cách loại trừ cho câu này. Tuyệt đối KHÔNG lộ đáp án đúng.', allowReveal: false },
          { label: 'Từ khóa quan trọng trong đề?', prompt: 'Chỉ ra các từ khóa quan trọng nhất trong đề bài này giúp mình (chưa lộ đáp án).', allowReveal: false },
          { label: 'Giải thích các thuật ngữ', prompt: 'Giải thích ngắn gọn, dễ hiểu các thuật ngữ chính xuất hiện trong câu này (chưa lộ đáp án).', allowReveal: false },
          { label: 'Mở đáp án & giải thích', prompt: 'Mở đáp án đúng và giải thích ngắn gọn, dễ hiểu vì sao đáp án đó đúng.', allowReveal: true, isRevealChip: true }
        );
      } else {
        suggestions.push(
          { label: 'Giải thích đáp án đúng', prompt: 'Giải thích ngắn gọn, dễ hiểu đáp án đúng của câu này.', allowReveal: true },
          { label: 'Phân tích từng lựa chọn', prompt: 'Phân tích ngắn gọn đúng/sai của từng phương án trong câu này.', allowReveal: true },
          { label: 'Mẹo nhớ nhanh khi đi thi', prompt: 'Cho mình mẹo nhớ nhanh câu này để đi thi đánh chuẩn.', allowReveal: true }
        );
      }
      if (q.isMulti) {
        suggestions.push({ label: 'Cách loại trừ đáp án nhiễu?', prompt: 'Câu này chọn nhiều đáp án. Gợi ý cách nhận diện và loại trừ phương án nhiễu giúp mình (chưa lộ đáp án).', allowReveal: false });
      }
      if (q.fillBlank) {
        suggestions.push({ label: 'Gợi ý dạng đáp án cần điền', prompt: 'Gợi ý cho mình dạng đáp án hoặc đơn vị/kiểu từ cần điền (không lộ đáp án chính xác).', allowReveal: false });
      }
      if (questionHasCode(q)) {
        suggestions.push({ label: 'Phân tích từng dòng code', prompt: 'Giải thích ngắn gọn luồng chạy từng dòng code trong câu hỏi này (không lộ đáp án nếu mình chưa trả lời).', allowReveal: false });
      }
      if (Array.isArray(q.images) && q.images.length > 0) {
        suggestions.push({ label: 'Cần nhìn chi tiết nào trên hình?', prompt: 'Với câu có hình minh họa này, mình cần tập trung kiểm tra những chi tiết nào trên hình để giải?', allowReveal: false });
      }
    }

    return suggestions.slice(0, 6);
  }

  function extractSuggestions(rawText) {
    const src = String(rawText || '');
    const markerIdx = src.search(/\n?\s*\[\[SUGGEST\]\]/i);
    if (markerIdx < 0) {
      return { text: src.trim(), followUps: [] };
    }
    const cleanText = src.slice(0, markerIdx).trim();
    const tail = src.slice(markerIdx).replace(/^\s*\[\[SUGGEST\]\]\s*/i, '').trim();
    const firstLine = tail.split('\n').map((l) => l.trim()).filter(Boolean).join(' | ');
    const seen = new Set();
    const followUps = firstLine
      .split(/\s*\|\s*/)
      .map((s) => s.replace(/^[-*•\d.)\s]+/, '').replace(/["`]+/g, '').trim())
      .filter((s) => {
        if (!s || s.length < 4 || s.length > 56) return false;
        const k = s.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 3);
    return { text: cleanText || src.trim(), followUps };
  }

  function buildFollowUpSuggestions(ctx, msgs, revealAllowed, hintFirstEnabled) {
    const c = ctx || currentCtx;
    const list = Array.isArray(msgs) ? msgs : [];
    const lastModel = [...list].reverse().find((m) => m && m.role === 'model' && !m.error);
    const hintMode = typeof hintFirstEnabled === 'boolean' ? hintFirstEnabled : state.hintFirst;
    const canReveal = Boolean(revealAllowed || c?.graded || !hintMode);

    if (lastModel && Array.isArray(lastModel.followUps) && lastModel.followUps.length > 0) {
      const asked = new Set(list.filter((m) => m.role === 'user').map((m) => String(m.text || '').toLowerCase()));
      const fresh = lastModel.followUps
        .filter((txt) => !asked.has(String(txt || '').toLowerCase()))
        .map((txt) => ({
          label: txt,
          prompt: txt,
          allowReveal: canReveal || /mở đáp án|đáp án đúng/i.test(txt),
          isRevealChip: !canReveal && /mở đáp án|đáp án đúng/i.test(txt)
        }));
      if (fresh.length > 0) return fresh.slice(0, 3);
    }

    const lastUserText = String([...list].reverse().find((m) => m && m.role === 'user')?.text || '').toLowerCase();
    const askedText = list.filter((m) => m.role === 'user').map((m) => String(m.text || '').toLowerCase()).join(' | ');
    const pool = [];

    if (!c || !c.question) {
      if (!/ví dụ/.test(lastUserText)) pool.push({ label: 'Cho 1 ví dụ dễ nhớ', prompt: 'Cho mình 1 ví dụ thực tế ngắn gọn dễ nhớ về phần vừa nói.', allowReveal: false });
      if (!/trắc nghiệm|câu hỏi/.test(lastUserText)) pool.push({ label: 'Cho 1 câu trắc nghiệm luyện tập', prompt: 'Ra cho mình 1 câu trắc nghiệm ngắn kiểm tra lại ý vừa giải thích (chưa đưa đáp án).', allowReveal: false });
      if (!/tóm tắt/.test(lastUserText)) pool.push({ label: 'Tóm tắt lại 3 ý chính', prompt: 'Tóm tắt lại nội dung vừa trao đổi thành đúng 3 ý ngắn gọn.', allowReveal: false });
      return pool.slice(0, 3);
    }

    if (!canReveal) {
      if (!/từ khóa/.test(askedText)) pool.push({ label: 'Từ khóa quan trọng?', prompt: 'Chỉ ra các từ khóa quan trọng trong đề (chưa lộ đáp án).', allowReveal: false });
      if (!/thuật ngữ/.test(askedText)) pool.push({ label: 'Giải thích thuật ngữ khó', prompt: 'Giải thích ngắn các thuật ngữ khó trong câu này (chưa lộ đáp án).', allowReveal: false });
      if (!/loại trừ/.test(askedText)) pool.push({ label: 'Gợi ý cách loại trừ', prompt: 'Gợi ý cách loại trừ bớt phương án nhiễu (chưa lộ đáp án).', allowReveal: false });
      pool.push({ label: 'Mở đáp án & giải thích', prompt: 'Mở đáp án đúng và giải thích ngắn gọn vì sao đúng.', allowReveal: true, isRevealChip: true });
    } else {
      if (!/mẹo/.test(lastUserText)) pool.push({ label: 'Mẹo nhớ nhanh?', prompt: 'Cho mình 1 mẹo nhớ nhanh để đi thi gặp lại chốt liền.', allowReveal: true });
      if (!/phân biệt|so sánh|nhiễu/.test(lastUserText)) pool.push({ label: 'Vì sao các đáp án khác sai?', prompt: 'So sánh ngắn gọn vì sao các đáp án còn lại sai.', allowReveal: true });
      if (!/ví dụ/.test(lastUserText)) pool.push({ label: 'Cho 1 ví dụ thực tế', prompt: 'Cho 1 ví dụ thực tế ngắn giúp mình nhớ lâu câu này.', allowReveal: true });
      if (!/tương tự/.test(lastUserText)) pool.push({ label: 'Cho 1 câu tương tự', prompt: 'Ra cho mình 1 câu trắc nghiệm tương tự để tự luyện (chưa đưa đáp án).', allowReveal: true });
    }

    return pool.slice(0, 3);
  }

  function buildSystemPrompt(ctx, revealAllowed, hintFirstEnabled) {
    const c = ctx || currentCtx;
    const hintMode = typeof hintFirstEnabled === 'boolean' ? hintFirstEnabled : state.hintFirst;
    const canReveal = Boolean(revealAllowed || c.graded || !hintMode);

    const lines = [
      'Bạn là trợ giảng AI ôn thi thân thiện trên web Học tập 123.',
      'Phong cách trả lời: tiếng Việt tự nhiên, ngắn gọn, dễ hiểu kiểu con người (ưu tiên gạch đầu dòng ngắn, in đậm từ khóa quan trọng, KHÔNG viết văn dài dòng).',
      'Môn đang học: ' + (c.courseTitle || c.courseCode || 'Chưa rõ') + ' (' + (c.courseCode || '') + ').'
    ];

    if (!c.question) {
      lines.push('Người dùng đang ở chế độ Hỏi tự do. Trả lời mọi câu hỏi liên quan đến môn học, có thể dùng ví dụ thực tế ngắn và mẹo nhớ nhanh.');
      return lines.join('\n');
    }

    const q = c.question;
    lines.push('--- NGỮ CẢNH CÂU HỎI HIỆN TẠI ---');
    lines.push('Câu #' + q.id + (q.topic ? ' | Chủ đề: ' + q.topic : ''));
    lines.push('Đề bài: ' + String(q.question || ''));
    if (Array.isArray(q.options) && q.options.length > 0) {
      lines.push('Các lựa chọn:');
      q.options.forEach((opt) => lines.push('- ' + opt.key + '. ' + String(opt.text || '')));
    } else if (q.fillBlank) {
      lines.push('Dạng câu: Điền khuyết.');
    }

    if (c.selectedKeys && c.selectedKeys.length > 0) {
      lines.push('Người dùng đang chọn/vừa chọn: ' + c.selectedKeys.join(', '));
    }
    const statusMap = {
      unanswered: 'Chưa trả lời',
      selected: 'Đang chọn (chưa chốt)',
      exam: 'Đang thi thử (chưa nộp)',
      correct: 'Đã trả lời ĐÚNG',
      wrong: 'Đã trả lời SAI',
      flipped: 'Đã lật thẻ xem đáp án'
    };
    lines.push('Trạng thái: ' + (statusMap[c.status] || c.status));

    if (canReveal) {
      if (q.fillBlank?.answer) {
        lines.push('Đáp án đúng: ' + q.fillBlank.answer);
      } else if (Array.isArray(q.correctKeys) && q.correctKeys.length > 0) {
        const correctTexts = (q.options || [])
          .filter((o) => q.correctKeys.includes(o.key))
          .map((o) => o.key + '. ' + o.text)
          .join(' | ');
        lines.push('Đáp án đúng: ' + (correctTexts || q.correctKeys.join(', ')));
      }
      if (q.explanation) {
        lines.push('Giải thích gốc: ' + q.explanation);
      }
    }

    // Include concise concepts/tips from SWTApp.conceptHelper when available
    try {
      const concepts = SWTApp.conceptHelper?.getConceptsForQuestion?.(q) || [];
      if (concepts.length > 0) {
        lines.push('Khái niệm liên quan trong tài liệu:');
        concepts.slice(0, 3).forEach((item) => {
          lines.push('- ' + item.term + ': ' + String(item.what || '').slice(0, 220));
        });
      }
      const tip = SWTApp.conceptHelper?.getQuestionTip?.(q);
      if (tip) {
        if (canReveal && tip.pick) {
          lines.push('Mẹo nhớ nhanh: Đề có "' + (tip.cue || '') + '" → Chọn "' + tip.pick + '"' + (tip.avoid ? ' (tránh "' + tip.avoid + '")' : '') + '.');
        } else if (tip.cue) {
          lines.push('Từ khóa gợi mở (chưa lộ đáp án): ' + tip.cue);
        }
      }
    } catch (_) {}

    if (!canReveal) {
      lines.push('');
      lines.push('QUY TẮC CHỐNG SPOIL (BẮT BUỘC):');
      lines.push('- Người dùng CHƯA chốt/chấm câu này và đang bật chế độ Gợi ý trước.');
      lines.push('- TUYỆT ĐỐI KHÔNG tiết lộ chữ cái đáp án đúng (A/B/C/D...), KHÔNG nêu thẳng nội dung đáp án đúng là cái nào.');
      lines.push('- Chỉ gợi ý từ khóa quan trọng, kiến thức nền ngắn gọn, và hướng tư duy để người dùng tự chọn.');
      lines.push('- Nếu người dùng muốn biết thẳng đáp án, nhắc họ bấm "Mở đáp án & giải thích".');
    } else {
      lines.push('');
      lines.push('Cho phép phân tích trực tiếp đáp án đúng, giải thích vì sao lựa chọn đúng/sai và đưa mẹo nhớ ngắn gọn.');
    }

    lines.push('');
    lines.push('Ở dòng CUỐI CÙNG của câu trả lời, luôn thêm đúng 1 dòng gợi ý 3 câu hỏi tiếp theo liên quan trực tiếp đến điều bạn vừa giải thích theo mẫu:');
    lines.push('[[SUGGEST]] Câu hỏi 1 | Câu hỏi 2 | Câu hỏi 3');
    lines.push('(Mỗi câu tối đa 7 từ tiếng Việt, ngắn gọn tự nhiên, ' + (!canReveal ? 'KHÔNG được lộ đáp án trong gợi ý' : 'hữu ích để đào sâu hoặc nhớ nhanh') + '.)');

    return lines.join('\n');
  }

  function formatInlineMarkdown(escapedLine) {
    const codeTokens = [];
    let out = escapedLine.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push('<code class="ai-inline-code">' + code + '</code>');
      return '@@AICODE' + idx + '@@';
    });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    out = out.replace(/@@AICODE(\d+)@@/g, (_, i) => codeTokens[Number(i)] || '');
    return out;
  }

  function renderMarkdownSafe(text) {
    const raw = String(text || '').replace(/\r\n/g, '\n');
    const codeBlocks = [];
    const withPlaceholders = raw.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      const safeCode = escapeHtml(code.replace(/\n$/, ''));
      const cls = lang ? ' data-lang="' + escapeHtml(lang) + '"' : '';
      codeBlocks.push('<pre class="ai-code-block"' + cls + '><code>' + safeCode + '</code></pre>');
      return '\n@@AIPRE' + idx + '@@\n';
    });

    const lines = escapeHtml(withPlaceholders).split('\n');
    let html = '';
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { html += '</ul>'; inUl = false; }
      if (inOl) { html += '</ol>'; inOl = false; }
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      const preMatch = trimmed.match(/^@@AIPRE(\d+)@@$/);
      if (preMatch) {
        closeLists();
        html += codeBlocks[Number(preMatch[1])] || '';
        continue;
      }
      if (!trimmed) {
        closeLists();
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        closeLists();
        html += '<div class="ai-md-h">' + formatInlineMarkdown(hMatch[2]) + '</div>';
        continue;
      }
      const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { html += '</ol>'; inOl = false; }
        if (!inUl) { html += '<ul class="ai-md-list">'; inUl = true; }
        html += '<li>' + formatInlineMarkdown(ulMatch[1]) + '</li>';
        continue;
      }
      const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (inUl) { html += '</ul>'; inUl = false; }
        if (!inOl) { html += '<ol class="ai-md-list">'; inOl = true; }
        html += '<li>' + formatInlineMarkdown(olMatch[1]) + '</li>';
        continue;
      }
      closeLists();
      html += '<p class="ai-md-p">' + formatInlineMarkdown(trimmed) + '</p>';
    }
    closeLists();
    return html;
  }

  function friendlyGeminiError(status, apiMessage) {
    const detail = String(apiMessage || '').slice(0, 180);
    if (status === 400 || status === 401 || status === 403) {
      return 'API Key không hợp lệ hoặc chưa có quyền dùng model này. Hãy kiểm tra lại trong ⚙️ Cài đặt.' + (detail ? '\n(' + detail + ')' : '');
    }
    if (status === 404) {
      return 'Không tìm thấy model "' + resolveModelId() + '". Hãy đổi sang `gemini-flash-lite-latest` hoặc `gemini-2.5-flash` trong ⚙️ Cài đặt.' + (detail ? '\n(' + detail + ')' : '');
    }
    if (status === 429) {
      return 'Vượt giới hạn gọi API (rate limit / quota). Đợi vài giây rồi thử lại hoặc đổi model khác.';
    }
    if (status >= 500) {
      return 'Máy chủ Gemini đang bận (' + status + '). Bạn thử gửi lại sau ít giây nhé.';
    }
    return detail || 'Không kết nối được tới Gemini API. Kiểm tra mạng hoặc API Key.';
  }

  async function callGemini({ messages, systemPrompt, maxOutputTokens = 1024, signal }) {
    const apiKey = String(state.apiKey || '').trim();
    if (!apiKey) {
      const err = new Error('Chưa nhập Gemini API Key.');
      err.code = 'NO_KEY';
      throw err;
    }
    const modelId = resolveModelId();
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(modelId) + ':generateContent';

    const contents = messages
      .filter((m) => m && !m.error && (m.role === 'user' || m.role === 'model') && m.text)
      .slice(-MAX_HISTORY_SENT)
      .map((m) => ({
        role: m.role === 'model' ? 'model' : 'user',
        parts: [{ text: String(m.text) }]
      }));

    const body = {
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens
      }
    };
    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body),
      signal
    });

    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) {
      const msg = friendlyGeminiError(res.status, data?.error?.message || '');
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }

    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('')
      .trim();
    if (!text) {
      throw new Error('Gemini không trả về nội dung (có thể bị chặn bộ lọc hoặc hết quota).');
    }
    return text;
  }

  function applyBubblePosition() {
    if (!dom.bubble) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const bw = dom.bubble.offsetWidth || 46;
    const bh = dom.bubble.offsetHeight || 46;
    if (state.bubblePos) {
      const x = clamp(state.bubblePos.x, 8, vw - bw - 8);
      const y = clamp(state.bubblePos.y, 8, vh - bh - 8);
      dom.bubble.style.left = x + 'px';
      dom.bubble.style.top = y + 'px';
      dom.bubble.style.right = 'auto';
      dom.bubble.style.bottom = 'auto';
    } else {
      dom.bubble.style.right = '18px';
      dom.bubble.style.bottom = '78px';
      dom.bubble.style.left = 'auto';
      dom.bubble.style.top = 'auto';
    }
  }

  function applyPanelRect() {
    if (!dom.panel) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = clamp(state.panelRect?.w || DEFAULT_W, Math.min(MIN_W, vw - 16), vw - 16);
    const h = clamp(state.panelRect?.h || DEFAULT_H, Math.min(MIN_H, vh - 16), vh - 16);
    let x = state.panelRect?.x;
    let y = state.panelRect?.y;
    if (typeof x !== 'number' || typeof y !== 'number') {
      const bRect = dom.bubble?.getBoundingClientRect();
      x = bRect && bRect.width > 0 ? bRect.right - w - 58 : vw - w - 72;
      y = bRect && bRect.height > 0 ? bRect.bottom - h : vh - h - 78;
    }
    x = clamp(x, 8, vw - w - 8);
    y = clamp(y, 8, vh - h - 8);
    dom.panel.style.width = w + 'px';
    dom.panel.style.height = h + 'px';
    dom.panel.style.left = x + 'px';
    dom.panel.style.top = y + 'px';
    state.panelRect = { x, y, w, h };
  }

  function updateStatusUI() {
    const meta = getStatusMeta(currentCtx);
    if (dom.badge) {
      dom.badge.textContent = meta.badgeText;
      dom.badge.className = 'ai-context-badge ' + meta.badgeClass;
      dom.badge.title = currentCtx.question
        ? ('Đang gắn với câu #' + currentCtx.question.id + ' (' + (currentCtx.question.topic || currentCtx.courseCode) + ')')
        : 'Đang ở chế độ hỏi tự do';
    }
    if (dom.bubbleDot) {
      dom.bubbleDot.style.background = meta.dotColor;
    }
    if (dom.bubble) {
      dom.bubble.title = 'AI Tutor — ' + meta.badgeText + ' (Bấm để mở · Kéo để di chuyển)';
    }
    if (dom.input) {
      dom.input.placeholder = currentCtx.question
        ? 'Hỏi về câu #' + currentCtx.question.id + '...'
        : 'Hỏi tự do...';
    }
  }

  function createSuggestionButton(item, className) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className + (item.isRevealChip ? ' is-reveal' : '');
    btn.textContent = item.label;
    btn.disabled = Boolean(activeAbort);
    btn.addEventListener('click', () => {
      if (item.isRevealChip) revealOnceForThread = true;
      sendPrompt(item.prompt, Boolean(item.allowReveal));
    });
    return btn;
  }

  function renderQuickBar() {
    // Suggestions are now rendered cleanly inside #ai-messages (centered when empty,
    // wrapped follow-up chips beneath the latest AI reply).
  }

  function renderMessages() {
    if (!dom.messages) return;
    dom.messages.replaceChildren();
    const thread = state.threads[activeThreadKey];
    const msgs = thread?.messages || [];

    if (!state.apiKey) {
      const box = document.createElement('div');
      box.className = 'ai-center-minimal';
      const title = document.createElement('div');
      title.className = 'ai-center-title';
      title.textContent = 'Nhập Gemini API Key để bắt đầu';
      const cfgBtn = document.createElement('button');
      cfgBtn.type = 'button';
      cfgBtn.className = 'btn btn-primary btn-sm';
      cfgBtn.textContent = '⚙ Mở cài đặt';
      cfgBtn.addEventListener('click', () => setViewMode('settings'));
      box.append(title, cfgBtn);
      dom.messages.appendChild(box);
      return;
    }

    if (msgs.length === 0) {
      const wrap = document.createElement('div');
      wrap.className = 'ai-suggest-center';
      const items = buildQuickSuggestions(currentCtx, state.hintFirst && !revealOnceForThread);
      items.forEach((item) => {
        wrap.appendChild(createSuggestionButton(item, 'ai-suggest-item'));
      });
      dom.messages.appendChild(wrap);
      return;
    }

    msgs.forEach((msg) => {
      const row = document.createElement('div');
      row.className = 'ai-msg ' + (msg.role === 'user' ? 'is-user' : 'is-model') + (msg.error ? ' is-error' : '');
      const body = document.createElement('div');
      body.className = 'ai-msg-body';
      if (msg.role === 'user') {
        body.textContent = msg.text;
      } else {
        body.innerHTML = renderMarkdownSafe(msg.text);
      }
      row.appendChild(body);

      if (msg.role === 'model' && !msg.error) {
        const actions = document.createElement('div');
        actions.className = 'ai-msg-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ai-msg-action-btn';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(msg.text).then(() => {
            copyBtn.textContent = 'Đã copy ✓';
            window.setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
          }).catch(() => {});
        });

        const noteBtn = document.createElement('button');
        noteBtn.type = 'button';
        noteBtn.className = 'ai-msg-action-btn';
        noteBtn.textContent = '+ Note';
        noteBtn.title = 'Chèn câu trả lời này vào khung Ghi chú';
        noteBtn.addEventListener('click', () => {
          const title = currentCtx.question
            ? '[AI • Câu #' + currentCtx.question.id + ' - ' + currentCtx.courseCode + ']'
            : '[AI • ' + currentCtx.courseCode + ']';
          const html = renderMarkdownSafe(msg.text);
          if (SWTApp.notes?.appendContent) {
            SWTApp.notes.appendContent({ title, html });
            noteBtn.textContent = 'Đã chèn ✓';
            window.setTimeout(() => { noteBtn.textContent = '+ Note'; }, 1400);
          }
        });

        actions.append(copyBtn, noteBtn);
        row.appendChild(actions);
      }
      dom.messages.appendChild(row);
    });

    if (activeAbort) {
      const typing = document.createElement('div');
      typing.className = 'ai-msg is-model is-loading';
      typing.innerHTML = '<div class="ai-msg-body"><span class="ai-dots">Đang suy nghĩ...</span></div>';
      dom.messages.appendChild(typing);
    } else {
      const followUps = buildFollowUpSuggestions(currentCtx, msgs, revealOnceForThread, state.hintFirst);
      if (followUps.length > 0) {
        const fuWrap = document.createElement('div');
        fuWrap.className = 'ai-followup-wrap';
        followUps.forEach((item) => {
          fuWrap.appendChild(createSuggestionButton(item, 'ai-followup-chip'));
        });
        dom.messages.appendChild(fuWrap);
      }
    }

    dom.messages.scrollTop = dom.messages.scrollHeight;
  }

  function renderHistoryList() {
    if (!dom.historyList) return;
    dom.historyList.replaceChildren();
    const entries = Object.entries(state.threads)
      .filter(([, t]) => t && Array.isArray(t.messages) && t.messages.length > 0)
      .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0));

    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ai-empty-state';
      empty.textContent = 'Chưa có cuộc trò chuyện nào được lưu.';
      dom.historyList.appendChild(empty);
      return;
    }

    entries.forEach(([key, t]) => {
      const item = document.createElement('div');
      item.className = 'ai-history-item' + (key === activeThreadKey ? ' is-active' : '');

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ai-history-open';
      const title = document.createElement('strong');
      title.textContent = t.label || key;
      const meta = document.createElement('span');
      meta.textContent = (t.courseCode || '') + ' · ' + t.messages.length + ' tin nhắn';
      openBtn.append(title, meta);
      openBtn.addEventListener('click', () => {
        activeThreadKey = key;
        setViewMode('chat');
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ai-history-del';
      delBtn.textContent = '×';
      delBtn.title = 'Xóa hội thoại này';
      delBtn.addEventListener('click', () => {
        delete state.threads[key];
        saveState();
        renderHistoryList();
        if (activeThreadKey === key) renderMessages();
      });

      item.append(openBtn, delBtn);
      dom.historyList.appendChild(item);
    });
  }

  function syncSettingsUI() {
    if (dom.apiKeyInput) dom.apiKeyInput.value = state.apiKey;
    if (dom.modelSelect) {
      dom.modelSelect.value = PRESET_MODELS.includes(state.model) ? state.model : 'custom';
    }
    if (dom.customModelInput) {
      dom.customModelInput.value = state.customModel;
      dom.customModelInput.hidden = dom.modelSelect?.value !== 'custom';
    }
    if (dom.hintFirstToggle) dom.hintFirstToggle.checked = state.hintFirst;
  }

  function setViewMode(mode) {
    viewMode = mode;
    if (dom.chatView) dom.chatView.hidden = mode !== 'chat';
    if (dom.settingsView) dom.settingsView.hidden = mode !== 'settings';
    if (dom.historyView) dom.historyView.hidden = mode !== 'history';
    dom.settingsBtn?.classList.toggle('is-active', mode === 'settings');
    dom.historyBtn?.classList.toggle('is-active', mode === 'history');
    if (mode === 'settings') {
      syncSettingsUI();
    } else if (mode === 'history') {
      renderHistoryList();
    } else {
      renderMessages();
      renderQuickBar();
    }
  }

  function updateComposerState() {
    const busy = Boolean(activeAbort);
    if (dom.sendBtn) dom.sendBtn.hidden = busy;
    if (dom.stopBtn) dom.stopBtn.hidden = !busy;
    if (dom.input) dom.input.disabled = busy;
    renderQuickBar();
  }

  function setOpen(nextOpen) {
    state.isOpen = Boolean(nextOpen);
    if (!dom.panel || !dom.bubble) return;
    if (state.isOpen) {
      dom.panel.hidden = false;
      dom.bubble.classList.add('is-open');
      applyPanelRect();
      syncContext();
      setViewMode(viewMode);
      SWTApp.floatingZ('ai');
    } else {
      dom.panel.hidden = true;
      dom.bubble.classList.remove('is-open');
      applyBubblePosition();
    }
    saveState();
  }

  let lastStatusKey = '';

  function syncContext() {
    const nextCtx = resolveCurrentContext();
    const nextKey = getThreadKey(nextCtx);
    const nextStatusKey = nextKey + '|' + nextCtx.status;
    const keyChanged = nextKey !== activeThreadKey;
    const statusChanged = nextStatusKey !== lastStatusKey;
    currentCtx = nextCtx;
    lastStatusKey = nextStatusKey;
    if (keyChanged) {
      activeThreadKey = nextKey;
      revealOnceForThread = false;
    }
    updateStatusUI();
    if (state.isOpen && viewMode === 'chat') {
      const msgCount = state.threads[activeThreadKey]?.messages?.length || 0;
      if (keyChanged || (statusChanged && msgCount === 0)) renderMessages();
    }
  }

  function setExamReviewQuestion(reviewCtx, shouldOpen) {
    if (!reviewCtx || !reviewCtx.question) return;
    const meta = getActiveCourseMeta();
    currentCtx = { ...reviewCtx, ...meta };
    activeThreadKey = getThreadKey(currentCtx);
    revealOnceForThread = true;
    updateStatusUI();
    if (shouldOpen) {
      viewMode = 'chat';
      setOpen(true);
    } else if (state.isOpen && viewMode === 'chat') {
      renderMessages();
      renderQuickBar();
    }
  }

  async function sendPrompt(rawText, allowReveal) {
    const text = String(rawText || '').trim();
    if (!text || activeAbort) return;
    if (!state.apiKey) {
      setViewMode('settings');
      if (dom.testStatus) {
        dom.testStatus.textContent = 'Nhập Gemini API Key rồi bấm Lưu để bắt đầu hỏi.';
        dom.testStatus.className = 'ai-test-status is-warn';
      }
      return;
    }

    if (allowReveal) revealOnceForThread = true;
    const key = activeThreadKey || getThreadKey(currentCtx);
    activeThreadKey = key;
    const thread = ensureThread(key, currentCtx);
    thread.messages.push({ role: 'user', text, ts: Date.now() });
    thread.updatedAt = Date.now();
    saveState();

    if (dom.input) {
      dom.input.value = '';
      dom.input.style.height = 'auto';
      dom.input.style.overflowY = 'hidden';
    }

    const controller = new AbortController();
    activeAbort = controller;
    updateComposerState();
    setViewMode('chat');

    try {
      const systemPrompt = buildSystemPrompt(currentCtx, Boolean(allowReveal || revealOnceForThread), state.hintFirst);
      const rawReply = await callGemini({
        messages: thread.messages,
        systemPrompt,
        maxOutputTokens: 1024,
        signal: controller.signal
      });
      const parsed = extractSuggestions(rawReply);
      thread.messages.push({ role: 'model', text: parsed.text, followUps: parsed.followUps, ts: Date.now() });
      thread.updatedAt = Date.now();
    } catch (err) {
      if (err && err.name === 'AbortError') {
        thread.messages.push({ role: 'model', text: '_Đã dừng câu trả lời._', ts: Date.now(), error: true });
      } else {
        thread.messages.push({ role: 'model', text: String(err?.message || 'Có lỗi xảy ra.'), ts: Date.now(), error: true });
      }
    } finally {
      activeAbort = null;
      saveState();
      updateComposerState();
      renderMessages();
    }
  }

  async function testApiKey() {
    if (!dom.testBtn || !dom.testStatus) return;
    saveSettingsFromInputs();
    if (!state.apiKey) {
      dom.testStatus.textContent = 'Chưa có API Key để kiểm tra.';
      dom.testStatus.className = 'ai-test-status is-error';
      return;
    }
    dom.testBtn.disabled = true;
    dom.testStatus.textContent = 'Đang kiểm tra kết nối (' + resolveModelId() + ')...';
    dom.testStatus.className = 'ai-test-status';
    try {
      await callGemini({
        messages: [{ role: 'user', text: 'Ping' }],
        systemPrompt: 'Chỉ trả lời đúng chữ OK.',
        maxOutputTokens: 8
      });
      dom.testStatus.textContent = 'Kết nối OK • Model: ' + resolveModelId();
      dom.testStatus.className = 'ai-test-status is-ok';
    } catch (err) {
      dom.testStatus.textContent = String(err?.message || 'Lỗi kết nối.');
      dom.testStatus.className = 'ai-test-status is-error';
    } finally {
      dom.testBtn.disabled = false;
    }
  }

  function saveSettingsFromInputs() {
    if (dom.apiKeyInput) state.apiKey = dom.apiKeyInput.value.trim();
    if (dom.modelSelect) state.model = dom.modelSelect.value;
    if (dom.customModelInput) state.customModel = dom.customModelInput.value.trim();
    if (dom.hintFirstToggle) state.hintFirst = Boolean(dom.hintFirstToggle.checked);
    saveState();
  }

  function bindDragAndResize() {
    // Bubble drag + click
    let bDrag = null;
    dom.bubble.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const rect = dom.bubble.getBoundingClientRect();
      bDrag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origX: rect.left, origY: rect.top, moved: false };
      dom.bubble.setPointerCapture(e.pointerId);
    });
    dom.bubble.addEventListener('pointermove', (e) => {
      if (!bDrag || e.pointerId !== bDrag.id) return;
      const dx = e.clientX - bDrag.startX;
      const dy = e.clientY - bDrag.startY;
      if (!bDrag.moved && Math.hypot(dx, dy) > 5) {
        bDrag.moved = true;
        dom.bubble.classList.add('is-dragging');
      }
      if (bDrag.moved) {
        const bw = dom.bubble.offsetWidth || 46;
        const bh = dom.bubble.offsetHeight || 46;
        const nx = clamp(bDrag.origX + dx, 8, window.innerWidth - bw - 8);
        const ny = clamp(bDrag.origY + dy, 8, window.innerHeight - bh - 8);
        dom.bubble.style.left = nx + 'px';
        dom.bubble.style.top = ny + 'px';
        dom.bubble.style.right = 'auto';
        dom.bubble.style.bottom = 'auto';
        state.bubblePos = { x: nx, y: ny };
      }
    });
    const endBubble = (e) => {
      if (!bDrag || e.pointerId !== bDrag.id) return;
      const wasMoved = bDrag.moved;
      bDrag = null;
      dom.bubble.classList.remove('is-dragging');
      if (wasMoved) saveState();
      else setOpen(!state.isOpen);
    };
    dom.bubble.addEventListener('pointerup', endBubble);
    dom.bubble.addEventListener('pointercancel', endBubble);

    // Panel header drag
    let pDrag = null;
    dom.dragHandle?.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input, select')) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      SWTApp.floatingZ('ai');
      const rect = dom.panel.getBoundingClientRect();
      pDrag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origX: rect.left, origY: rect.top, w: rect.width, h: rect.height };
      dom.dragHandle.setPointerCapture(e.pointerId);
      dom.panel.classList.add('is-dragging');
    });
    dom.dragHandle?.addEventListener('pointermove', (e) => {
      if (!pDrag || e.pointerId !== pDrag.id) return;
      const nx = clamp(pDrag.origX + (e.clientX - pDrag.startX), 8, window.innerWidth - pDrag.w - 8);
      const ny = clamp(pDrag.origY + (e.clientY - pDrag.startY), 8, window.innerHeight - pDrag.h - 8);
      dom.panel.style.left = nx + 'px';
      dom.panel.style.top = ny + 'px';
      state.panelRect = { x: nx, y: ny, w: pDrag.w, h: pDrag.h };
    });
    const endPanelDrag = (e) => {
      if (!pDrag || e.pointerId !== pDrag.id) return;
      pDrag = null;
      dom.panel.classList.remove('is-dragging');
      saveState();
    };
    dom.dragHandle?.addEventListener('pointerup', endPanelDrag);
    dom.dragHandle?.addEventListener('pointercancel', endPanelDrag);

    // 8-direction free resize
    let rState = null;
    dom.panel.querySelectorAll('[data-ai-resize]').forEach((handle) => {
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.stopPropagation();
        e.preventDefault();
        SWTApp.floatingZ('ai');
        const rect = dom.panel.getBoundingClientRect();
        rState = {
          id: e.pointerId,
          dir: handle.getAttribute('data-ai-resize') || 'se',
          startX: e.clientX,
          startY: e.clientY,
          origX: rect.left,
          origY: rect.top,
          origW: rect.width,
          origH: rect.height
        };
        handle.setPointerCapture(e.pointerId);
        dom.panel.classList.add('is-resizing');
      });
      handle.addEventListener('pointermove', (e) => {
        if (!rState || e.pointerId !== rState.id) return;
        const dx = e.clientX - rState.startX;
        const dy = e.clientY - rState.startY;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let { origX: x, origY: y, origW: w, origH: h, dir } = rState;
        const minW = Math.min(MIN_W, vw - 16);
        const minH = Math.min(MIN_H, vh - 16);

        if (dir.includes('e')) w = clamp(rState.origW + dx, minW, vw - x - 8);
        if (dir.includes('s')) h = clamp(rState.origH + dy, minH, vh - y - 8);
        if (dir.includes('w')) {
          const maxLeft = rState.origX + rState.origW - minW;
          x = clamp(rState.origX + dx, 8, maxLeft);
          w = rState.origW + (rState.origX - x);
        }
        if (dir.includes('n')) {
          const maxTop = rState.origY + rState.origH - minH;
          y = clamp(rState.origY + dy, 8, maxTop);
          h = rState.origH + (rState.origY - y);
        }

        dom.panel.style.left = x + 'px';
        dom.panel.style.top = y + 'px';
        dom.panel.style.width = w + 'px';
        dom.panel.style.height = h + 'px';
        state.panelRect = { x, y, w, h };
      });
      const endResize = (e) => {
        if (!rState || e.pointerId !== rState.id) return;
        rState = null;
        dom.panel.classList.remove('is-resizing');
        saveState();
      };
      handle.addEventListener('pointerup', endResize);
      handle.addEventListener('pointercancel', endResize);
    });
  }

  function init() {
    if (initialized) {
      syncContext();
      return;
    }
    dom.bubble = document.getElementById('ai-bubble');
    dom.bubbleDot = document.getElementById('ai-bubble-dot');
    dom.panel = document.getElementById('ai-panel');
    dom.dragHandle = document.getElementById('ai-drag-handle');
    dom.badge = document.getElementById('ai-context-badge');
    dom.historyBtn = document.getElementById('ai-history-btn');
    dom.newChatBtn = document.getElementById('ai-new-chat-btn');
    dom.settingsBtn = document.getElementById('ai-settings-btn');
    dom.minBtn = document.getElementById('ai-minimize-btn');
    dom.chatView = document.getElementById('ai-chat-view');
    dom.messages = document.getElementById('ai-messages');
    dom.quickBar = document.getElementById('ai-quick-bar');
    dom.composer = document.getElementById('ai-composer');
    dom.input = document.getElementById('ai-input');
    dom.sendBtn = document.getElementById('ai-send-btn');
    dom.stopBtn = document.getElementById('ai-stop-btn');
    dom.settingsView = document.getElementById('ai-settings-view');
    dom.apiKeyInput = document.getElementById('ai-api-key-input');
    dom.toggleKeyBtn = document.getElementById('ai-toggle-key-btn');
    dom.modelSelect = document.getElementById('ai-model-select');
    dom.customModelInput = document.getElementById('ai-custom-model-input');
    dom.hintFirstToggle = document.getElementById('ai-hint-first-toggle');
    dom.saveSettingsBtn = document.getElementById('ai-save-settings-btn');
    dom.testBtn = document.getElementById('ai-test-key-btn');
    dom.testStatus = document.getElementById('ai-test-status');
    dom.clearHistoryBtn = document.getElementById('ai-clear-history-btn');
    dom.historyView = document.getElementById('ai-history-view');
    dom.historyList = document.getElementById('ai-history-list');
    dom.historyBackBtn = document.getElementById('ai-history-back-btn');
    dom.settingsBackBtn = document.getElementById('ai-settings-back-btn');

    if (!dom.bubble || !dom.panel) return;
    initialized = true;
    loadState();
    syncSettingsUI();
    bindDragAndResize();

    dom.panel.addEventListener('pointerdown', () => SWTApp.floatingZ('ai'));

    // Keep global shortcuts from firing while interacting inside AI panel
    dom.panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (viewMode !== 'chat') setViewMode('chat');
        else setOpen(false);
        return;
      }
      e.stopPropagation();
    });

    dom.minBtn?.addEventListener('click', () => setOpen(false));
    dom.settingsBtn?.addEventListener('click', () => setViewMode(viewMode === 'settings' ? 'chat' : 'settings'));
    dom.historyBtn?.addEventListener('click', () => setViewMode(viewMode === 'history' ? 'chat' : 'history'));
    dom.historyBackBtn?.addEventListener('click', () => setViewMode('chat'));
    dom.settingsBackBtn?.addEventListener('click', () => setViewMode('chat'));

    dom.newChatBtn?.addEventListener('click', () => {
      const key = getThreadKey(currentCtx);
      activeThreadKey = key;
      if (state.threads[key]) {
        state.threads[key].messages = [];
        state.threads[key].updatedAt = Date.now();
        saveState();
      }
      revealOnceForThread = false;
      setViewMode('chat');
    });

    dom.toggleKeyBtn?.addEventListener('click', () => {
      if (!dom.apiKeyInput) return;
      const show = dom.apiKeyInput.type === 'password';
      dom.apiKeyInput.type = show ? 'text' : 'password';
      dom.toggleKeyBtn.textContent = show ? 'Ẩn' : 'Hiện';
    });

    dom.modelSelect?.addEventListener('change', () => {
      if (dom.customModelInput) {
        dom.customModelInput.hidden = dom.modelSelect.value !== 'custom';
      }
    });

    dom.saveSettingsBtn?.addEventListener('click', () => {
      saveSettingsFromInputs();
      if (dom.testStatus) {
        dom.testStatus.textContent = 'Đã lưu • Model: ' + resolveModelId();
        dom.testStatus.className = 'ai-test-status is-ok';
      }
      renderQuickBar();
    });

    dom.testBtn?.addEventListener('click', testApiKey);

    dom.clearHistoryBtn?.addEventListener('click', () => {
      if (dom.clearHistoryBtn.dataset.confirm !== 'yes') {
        dom.clearHistoryBtn.dataset.confirm = 'yes';
        dom.clearHistoryBtn.textContent = 'Bấm lại để xóa hết';
        window.setTimeout(() => {
          if (dom.clearHistoryBtn) {
            dom.clearHistoryBtn.dataset.confirm = '';
            dom.clearHistoryBtn.textContent = 'Xóa toàn bộ lịch sử chat';
          }
        }, 3000);
        return;
      }
      dom.clearHistoryBtn.dataset.confirm = '';
      dom.clearHistoryBtn.textContent = 'Xóa toàn bộ lịch sử chat';
      state.threads = {};
      saveState();
      if (dom.testStatus) {
        dom.testStatus.textContent = 'Đã xóa toàn bộ lịch sử chat.';
        dom.testStatus.className = 'ai-test-status is-ok';
      }
      renderMessages();
    });

    dom.composer?.addEventListener('submit', (e) => {
      e.preventDefault();
      sendPrompt(dom.input?.value || '', false);
    });

    dom.input?.addEventListener('input', () => {
      dom.input.style.height = 'auto';
      const nextH = Math.min(96, dom.input.scrollHeight);
      dom.input.style.height = nextH + 'px';
      dom.input.style.overflowY = dom.input.scrollHeight > 96 ? 'auto' : 'hidden';
    });

    dom.input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendPrompt(dom.input.value, false);
      }
    });

    dom.stopBtn?.addEventListener('click', () => {
      activeAbort?.abort();
    });

    window.addEventListener('resize', () => {
      applyBubblePosition();
      if (state.isOpen) applyPanelRect();
    });

    applyBubblePosition();
    syncContext();
    if (state.isOpen) setOpen(true);
  }

  SWTApp.aiChat = {
    init,
    syncContext,
    setExamReviewQuestion,
    buildQuickSuggestions,
    buildFollowUpSuggestions,
    extractSuggestions,
    buildSystemPrompt,
    renderMarkdownSafe,
    resolveModelId,
    _pruneThreads: pruneThreads,
    focusPanel() {
      if (!state.isOpen) setOpen(true);
      else SWTApp.floatingZ('ai');
    },
    setZIndex(panelZ) {
      if (dom.panel) dom.panel.style.zIndex = String(panelZ);
      if (dom.bubble) dom.bubble.style.zIndex = String(panelZ + 1);
    }
  };
})();
