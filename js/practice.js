(function () {
  'use strict';

  const SWTApp = (window.SWTApp = window.SWTApp || {});
  const CLUSTER_SIZE = 10;
  const REQUIRED_RECALLS = 2;
  let allQuestions = [], filteredQuestions = [], clusterQuestions = [], deck = [], index = 0, customSubsetIds = null;
  let customSubsetOrder = null, customSubsetLabel = '';
  let clusterIndex = 0, recallStreaks = {};
  let pickerClusterIndex = 0;
  let selectedKeys = new Set(), graded = false, wasRevealed = false, lastCorrect = false;
  let practiceFlipped = false;
  let optionCache = new Map(), autoNextTimer = null, fcDeck = [], fcIndex = 0;

  function clearAutoNext() {
    if (autoNextTimer) { window.clearTimeout(autoNextTimer); autoNextTimer = null; }
  }

  function resetTurn() {
    clearAutoNext();
    selectedKeys = new Set();
    graded = wasRevealed = lastCorrect = false;
    practiceFlipped = false;
    syncPracticeFlip();
    SWTApp.conceptHelper?.resetConceptBox(
      SWTApp.utils.byId('practice-concept-btn'),
      SWTApp.utils.byId('practice-concept-box')
    );
  }

  function setDisabledList(ids, disabled) {
    ids.forEach((id) => { const n = SWTApp.utils.byId(id); if (n) n.disabled = disabled; });
  }

  function getDisplayedOptions(q) {
    const { byId, shuffle } = SWTApp.utils;
    if (!q || !Array.isArray(q.options)) return [];
    if (!byId('practice-shuffle-options')?.checked) return q.options;
    if (!optionCache.has(q.id)) optionCache.set(q.id, shuffle(q.options));
    return optionCache.get(q.id);
  }

  function lessonNumberFromTopic(topic) {
    const match = String(topic || '').match(/^\s*(\d+)/);
    return match ? Number(match[1]) : 0;
  }

  function keywordScore(blob, keywords) {
    const { normalizeText } = SWTApp.utils;
    const searchable = (value) => normalizeText(value).replace(/[^a-z0-9]+/g, ' ').trim();
    const haystack = ' ' + searchable(blob) + ' ';
    return (keywords || []).reduce((score, keyword) => {
      const needle = searchable(keyword);
      if (!needle || !haystack.includes(' ' + needle + ' ')) return score;
      return score + Math.max(1, needle.split(' ').length);
    }, 0);
  }

  function getQuestionKnowledge(q) {
    const courseCode = SWTApp.app?.getCourse().code;
    const data = courseCode === 'PRJ301'
      ? window.PRJ301_STUDY
      : courseCode === 'SSG105' ? window.SSG105_STUDY : null;
    if (!data || !Array.isArray(data.lessons)) return null;

    const lessonNumber = lessonNumberFromTopic(q.topic);
    const lesson = data.lessons.find((item) => Number(item.number) === lessonNumber);
    if (!lesson) return null;

    const correctText = (q.options || [])
      .filter((option) => (q.correctKeys || []).includes(option.key))
      .map((option) => option.text)
      .join(' ');
    const questionBlob = [q.question, q.topic, correctText, q.explanation].join(' ');
    const specific = (data.questionKnowledge || [])
      .filter((item) => Number(item.lesson) === lessonNumber)
      .map((item) => ({ ...item, score: keywordScore(questionBlob, item.keywords) }))
      .sort((a, b) => b.score - a.score);

    let items = specific.filter((item) => item.score > 0).slice(0, 2);
    if (!items.length) {
      items = (lesson.points || []).map((point) => {
        if (typeof point === 'string') {
          const keywords = SWTApp.utils.normalizeText(point).split(/[^a-z0-9]+/).filter((word) => word.length >= 5);
          return { term: 'Kiến thức chính', text: point, score: keywordScore(questionBlob, keywords) };
        }
        const keywords = SWTApp.utils.normalizeText(point.term).split(/[^a-z0-9]+/).filter(Boolean);
        return { term: point.term, text: point.text, score: keywordScore(questionBlob, keywords) };
      }).sort((a, b) => b.score - a.score).slice(0, 2);
    }

    return { lesson, items };
  }

  function getQuestionDistinction(q) {
    if (!q) return null;
    const courseCode = SWTApp.app?.getCourse()?.code;
    const studyData = courseCode === 'PRJ301'
      ? window.PRJ301_STUDY
      : courseCode === 'SWT301'
      ? window.SWT301_STUDY
      : courseCode === 'SSG105'
      ? window.SSG105_STUDY
      : null;
    if (!studyData?.distinctions) return null;
    for (const group of studyData.distinctions) {
      const matchedItem = (group.items || []).find((item) => item.id === q.id);
      if (matchedItem) {
        const otherItems = (group.items || []).filter((item) => item.id !== q.id);
        return { group, matchedItem, otherItems };
      }
    }
    return null;
  }

  function renderPracticeKnowledge(q) {
    const { byId, el } = SWTApp.utils;
    const wrap = byId('practice-knowledge-wrap');
    const button = byId('practice-knowledge-btn');
    const panel = byId('practice-knowledge-panel');
    if (!wrap || !button || !panel) return;

    const knowledge = graded ? getQuestionKnowledge(q) : null;
    const dist = graded ? getQuestionDistinction(q) : null;
    wrap.hidden = !(knowledge || dist);
    panel.hidden = true;
    panel.replaceChildren();
    button.setAttribute('aria-expanded', 'false');
    button.textContent = dist ? 'Hiện kiến thức & bẫy phân biệt của câu này' : 'Hiện kiến thức của câu này';
    if (!knowledge && !dist) return;

    if (dist) {
      const distBox = el('div', 'practice-knowledge-distinction');
      const distHead = el('div', 'practice-distinction-badge', '⚠️ CÂU DỄ NHẦM LẪN: ' + dist.group.title);
      const distRule = el('div', 'practice-distinction-rule');
      distRule.innerHTML = dist.group.rule;
      distBox.append(distHead, distRule);

      if (dist.otherItems.length > 0) {
        distBox.appendChild(el('div', 'practice-distinction-sub', 'Các câu hỏi tương đồng dễ nhầm khác:'));
        const othersList = el('div', 'practice-distinction-others');
        dist.otherItems.slice(0, 3).forEach((other) => {
          const otherCard = el('div', 'practice-distinction-other-card');
          otherCard.innerHTML = `<strong>Câu #${other.id} [${other.tag || other.topic}]:</strong> ${other.stemHtml} <br><span class="badge badge-success">Đáp án: ${(other.correctKeys || []).join(', ')}</span> <em>${other.correctTextHtml}</em>`;
          othersList.appendChild(otherCard);
        });
        distBox.appendChild(othersList);
      }
      panel.appendChild(distBox);
    }

    if (knowledge) {
      const heading = el('div', 'practice-knowledge-heading');
      heading.append(
        el('span', 'badge badge-accent', 'Bài ' + knowledge.lesson.number),
        el('strong', '', knowledge.lesson.title)
      );
      panel.appendChild(heading);

      const list = el('div', 'practice-knowledge-list');
      knowledge.items.forEach((item) => {
        const article = el('article', 'practice-knowledge-item');
        article.append(el('mark', '', item.term || 'Khái niệm'), el('p', '', item.text || ''));
        list.appendChild(article);
      });
      panel.appendChild(list);

      const openLesson = el('button', 'btn btn-ghost btn-sm practice-open-lesson-btn', 'Mở bài học đầy đủ');
      openLesson.type = 'button';
      openLesson.addEventListener('click', () => {
        SWTApp.app?.selectTab('tab-study');
        const lessonNode = document.getElementById('lesson-' + knowledge.lesson.number);
        if (lessonNode) {
          lessonNode.open = true;
          window.requestAnimationFrame(() => lessonNode.scrollIntoView({ block: 'start', behavior: 'smooth' }));
        }
      });
      panel.appendChild(openLesson);
    }

    button.onclick = () => {
      clearAutoNext();
      const willOpen = panel.hidden;
      panel.hidden = !willOpen;
      button.setAttribute('aria-expanded', String(willOpen));
      button.textContent = willOpen
        ? (dist ? 'Ẩn kiến thức & bẫy phân biệt' : 'Ẩn kiến thức của câu này')
        : (dist ? 'Hiện kiến thức & bẫy phân biệt của câu này' : 'Hiện kiến thức của câu này');
    };
  }

  function recallFor(id) {
    const stored = Number(recallStreaks[String(id)]);
    if (stored > 0) return Math.min(REQUIRED_RECALLS, stored);
    const rec = SWTApp.storage.getRecord(id);
    if (rec.mastery === 2) return REQUIRED_RECALLS;
    const correctCount = Math.max(0, (rec.attempts || 0) - (rec.wrongCount || 0));
    return Math.min(REQUIRED_RECALLS, Math.max(0, rec.correctStreak || 0, correctCount));
  }

  function clusterSlotOf(questionId) {
    return clusterQuestions.findIndex((q) => q.id === questionId);
  }

  function clusterIsComplete() {
    return clusterQuestions.length > 0 && clusterQuestions.every((q) => recallFor(q.id) >= REQUIRED_RECALLS);
  }

  function totalClusters() {
    return Math.max(1, Math.ceil(filteredQuestions.length / CLUSTER_SIZE));
  }

  function setClusterIndex(nextIndex) {
    clusterIndex = Math.min(totalClusters() - 1, Math.max(0, Number(nextIndex) || 0));
    SWTApp.storage.setPracticeClusterIndex(clusterIndex);
  }

  function updateClusterProgress() {
    const { byId, el, setText } = SWTApp.utils;
    const items = clusterQuestions.length > 0 ? clusterQuestions : deck;
    const total = items.length;
    const mastered = items.filter((q) => recallFor(q.id) >= REQUIRED_RECALLS).length;
    const recalls = items.reduce((sum, q) => sum + recallFor(q.id), 0);
    const required = total * REQUIRED_RECALLS;
    const pct = required > 0 ? Math.round((recalls / required) * 100) : 0;
    const currentQId = deck[index]?.id;
    setText('practice-cluster-label', 'Cụm ' + (clusterIndex + 1) + '/' + totalClusters());
    setText('practice-cluster-range', total ? 'Câu ' + (clusterIndex * CLUSTER_SIZE + 1) + '–' + (clusterIndex * CLUSTER_SIZE + total) : 'Không có câu');
    setText('practice-cluster-mastered', 'Thuộc ' + mastered + '/' + total);
    setText('practice-cluster-recalls', 'Nhớ ' + recalls + '/' + required);
    const fill = byId('practice-cluster-progress-fill');
    if (fill) fill.style.inlineSize = pct + '%';
    const track = fill?.parentElement;
    if (track) track.setAttribute('aria-valuenow', String(pct));

    const steps = byId('practice-cluster-steps');
    if (steps) {
      steps.replaceChildren();
      items.forEach((q, slotIdx) => {
        const streak = recallFor(q.id);
        const stepNumber = slotIdx + 1;
        const globalNumber = clusterIndex * CLUSTER_SIZE + stepNumber;
        const isCurrent = q.id === currentQId;
        const step = el('button', 'cluster-step' + (streak === 1 ? ' is-learning' : streak >= 2 ? ' is-mastered' : ''), String(stepNumber));
        step.type = 'button';
        step.title = 'Câu ' + globalNumber + ' (#' + q.id + '): ' + streak + '/' + REQUIRED_RECALLS + ' lượt nhớ đúng';
        step.setAttribute('aria-label', step.title);
        step.setAttribute('aria-current', String(isCurrent));
        step.addEventListener('click', () => {
          const targetDeckIdx = deck.findIndex((item) => item.id === q.id);
          if (targetDeckIdx < 0) return;
          const currentSlotIdx = clusterSlotOf(currentQId);
          const direction = slotIdx - (currentSlotIdx >= 0 ? currentSlotIdx : targetDeckIdx);
          index = targetDeckIdx;
          resetTurn();
          renderPractice();
          if (direction) animatePracticeChange(direction);
          scrollQuestionIntoView();
        });
        steps.appendChild(step);
      });
    }
  }

  function questionsForCluster(targetIndex) {
    const start = Math.max(0, Number(targetIndex) || 0) * CLUSTER_SIZE;
    return filteredQuestions.slice(start, start + CLUSTER_SIZE);
  }

  function getClusterStats(questions) {
    const items = Array.isArray(questions) ? questions : [];
    const mastered = items.filter((question) => recallFor(question.id) >= REQUIRED_RECALLS).length;
    const studied = items.filter((question) => recallFor(question.id) > 0 || SWTApp.storage.getRecord(question.id).mastery > 0).length;
    const recalls = items.reduce((sum, question) => sum + recallFor(question.id), 0);
    const required = items.length * REQUIRED_RECALLS;
    const status = items.length > 0 && mastered === items.length
      ? 'completed'
      : recalls > 0 || studied > 0 ? 'learning' : 'unstarted';
    return { total: items.length, mastered, studied, recalls, required, status };
  }

  function clusterStatusLabel(status) {
    if (status === 'completed') return 'Đã hoàn thành';
    if (status === 'learning') return 'Đang học';
    return 'Chưa học';
  }

  function clusterStatusBadgeClass(status) {
    if (status === 'completed') return 'badge-success';
    if (status === 'learning') return 'badge-warning';
    return '';
  }

  function updateClusterFilterSummary() {
    const { byId, setText } = SWTApp.utils;
    const mode = byId('practice-filter-mode');
    const topic = byId('practice-filter-topic');
    const modeText = customSubsetIds ? (customSubsetLabel || 'Bộ câu luyện riêng') : (mode?.selectedOptions?.[0]?.textContent || 'Tất cả câu hỏi');
    const topicText = topic?.selectedOptions?.[0]?.textContent || 'Tất cả chủ đề';
    setText('practice-cluster-filter-summary', modeText + ' · ' + topicText + ' · ' + filteredQuestions.length + ' câu');
  }

  function renderClusterPickerList() {
    const { byId, el, setText } = SWTApp.utils;
    const listView = byId('practice-cluster-picker-list-view');
    const detailView = byId('practice-cluster-detail-view');
    const list = byId('practice-cluster-picker-list');
    if (!list || !listView || !detailView) return;
    listView.hidden = false;
    detailView.hidden = true;
    list.replaceChildren();
    updateClusterFilterSummary();

    const clusters = [];
    if (filteredQuestions.length > 0) {
      for (let targetIndex = 0; targetIndex < Math.ceil(filteredQuestions.length / CLUSTER_SIZE); targetIndex += 1) {
        const questions = questionsForCluster(targetIndex);
        clusters.push({ targetIndex, questions, stats: getClusterStats(questions) });
      }
    }
    const counts = { completed: 0, learning: 0, unstarted: 0 };
    clusters.forEach((cluster) => { counts[cluster.stats.status] += 1; });
    setText('cluster-picker-completed-count', String(counts.completed));
    setText('cluster-picker-learning-count', String(counts.learning));
    setText('cluster-picker-unstarted-count', String(counts.unstarted));

    const statusFilter = byId('practice-cluster-status-filter')?.value || 'all';
    const visibleClusters = clusters.filter((cluster) => statusFilter === 'all' || cluster.stats.status === statusFilter);
    byId('practice-cluster-picker-empty').hidden = visibleClusters.length > 0;
    visibleClusters.forEach(({ targetIndex, stats }) => {
      const start = targetIndex * CLUSTER_SIZE + 1;
      const end = start + stats.total - 1;
      const button = el('button', 'cluster-picker-card status-' + stats.status + (targetIndex === clusterIndex ? ' is-current' : ''));
      button.type = 'button';
      button.dataset.clusterIndex = String(targetIndex);
      button.setAttribute('role', 'listitem');
      const heading = el('span', 'cluster-picker-card-heading');
      heading.append(
        el('strong', '', 'Cụm ' + (targetIndex + 1)),
        el('span', ('badge ' + clusterStatusBadgeClass(stats.status)).trim(), clusterStatusLabel(stats.status))
      );
      const range = el('span', 'cluster-picker-card-range', 'Câu ' + start + '–' + end);
      const progressText = el('span', 'cluster-picker-card-progress', stats.mastered + '/' + stats.total + ' hoàn thành · ' + stats.studied + '/' + stats.total + ' đã học · ' + stats.recalls + '/' + stats.required + ' lượt nhớ');
      const track = el('span', 'cluster-picker-card-track');
      const fill = el('span', 'cluster-picker-card-fill');
      fill.style.inlineSize = (stats.required > 0 ? Math.round((stats.recalls / stats.required) * 100) : 0) + '%';
      track.appendChild(fill);
      button.append(heading, range, progressText, track);
      list.appendChild(button);
    });
  }

  function renderClusterPickerDetail(targetIndex) {
    const { byId, el, setText } = SWTApp.utils;
    const questions = questionsForCluster(targetIndex);
    if (questions.length === 0) return;
    pickerClusterIndex = targetIndex;
    const stats = getClusterStats(questions);
    byId('practice-cluster-picker-list-view').hidden = true;
    byId('practice-cluster-detail-view').hidden = false;
    setText('practice-cluster-detail-title', 'Cụm ' + (targetIndex + 1));
    setText('practice-cluster-detail-summary', stats.mastered + '/' + stats.total + ' câu hoàn thành · ' + stats.studied + '/' + stats.total + ' câu đã học · ' + stats.recalls + '/' + stats.required + ' lượt nhớ');
    const statusBadge = byId('practice-cluster-detail-status');
    if (statusBadge) {
      statusBadge.className = ('badge ' + clusterStatusBadgeClass(stats.status)).trim();
      statusBadge.textContent = clusterStatusLabel(stats.status);
    }

    const list = byId('practice-cluster-question-list');
    list.replaceChildren();
    questions.forEach((question, questionIndex) => {
      const recall = recallFor(question.id);
      const completed = recall >= REQUIRED_RECALLS;
      const studied = recall > 0 || SWTApp.storage.getRecord(question.id).mastery > 0;
      const item = el('article', 'cluster-question-item' + (completed ? ' is-completed' : studied ? ' is-learning' : ''));
      item.setAttribute('role', 'listitem');
      const heading = el('div', 'cluster-question-heading');
      heading.append(
        el('strong', '', 'Câu ' + (targetIndex * CLUSTER_SIZE + questionIndex + 1) + ' · #' + question.id),
        el('span', ('badge ' + (completed ? 'badge-success' : studied ? 'badge-warning' : '')).trim(), completed ? 'Hoàn thành 2/2' : recall > 0 ? 'Đang nhớ 1/2' : studied ? 'Đã học · nhớ 0/2' : 'Chưa học 0/2')
      );
      const previewText = String(question.question || '').replace(/```[\s\S]*?```/g, '[Đoạn mã]').replace(/\s+/g, ' ').trim();
      const preview = el('p', 'cluster-question-preview', previewText);
      const openButton = el('button', 'btn btn-sm btn-secondary', 'Mở câu');
      openButton.type = 'button';
      openButton.dataset.clusterQuestionId = String(question.id);
      item.append(heading, preview, openButton);
      list.appendChild(item);
    });

    const useButton = byId('practice-cluster-use-btn');
    if (useButton) useButton.textContent = stats.status === 'completed' ? 'Ôn cụm này' : 'Học cụm này';
    const restartButton = byId('practice-cluster-restart-btn');
    if (restartButton) {
      restartButton.disabled = stats.status === 'unstarted';
      restartButton.title = stats.status === 'unstarted' ? 'Cụm này chưa có tiến độ để luyện lại.' : 'Đặt lượt nhớ của các câu trong cụm về 0/2 và học lại từ câu đầu.';
    }
  }

  function openClusterPicker() {
    const statusFilter = SWTApp.utils.byId('practice-cluster-status-filter');
    if (statusFilter) statusFilter.value = 'all';
    renderClusterPickerList();
    const dialog = SWTApp.utils.byId('practice-cluster-picker-dialog');
    if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
    else dialog?.setAttribute('open', '');
  }

  function usePickerCluster(resetProgress) {
    const questions = questionsForCluster(pickerClusterIndex);
    if (questions.length === 0) return;
    if (resetProgress) {
      SWTApp.storage.resetPracticeRecall(questions.map((question) => question.id));
      questions.forEach((question) => { recallStreaks[String(question.id)] = 0; });
    }
    setClusterIndex(pickerClusterIndex);
    index = 0;
    SWTApp.utils.byId('practice-cluster-picker-dialog')?.close();
    buildPracticeDeck(null, false);
    scrollQuestionIntoView();
  }

  function examPickerCluster() {
    const questions = questionsForCluster(pickerClusterIndex);
    if (questions.length === 0) return;
    const ids = questions.map((question) => question.id);
    if (!SWTApp.exam?.startWithQuestions(ids)) return;
    SWTApp.utils.byId('practice-cluster-picker-dialog')?.close();
    SWTApp.app?.selectTab('tab-exam');
  }

  function updateQuickControls(q) {
    const availableKeys = new Set((q?.options || []).map((option) => String(option.key).toUpperCase()));
    document.querySelectorAll('[data-practice-answer-key]').forEach((button) => {
      const key = button.dataset.practiceAnswerKey;
      button.hidden = !availableKeys.has(key);
      button.disabled = graded || !availableKeys.has(key);
      button.classList.toggle('is-selected', selectedKeys.has(key));
    });
  }

  function updateCustomBanner() {
    const { byId, setText } = SWTApp.utils;
    const banner = byId('practice-custom-banner');
    if (!banner) return;
    const mode = byId('practice-filter-mode')?.value || 'all';
    const isConfusingMode = !customSubsetIds && (mode === 'same-options' || mode === 'similar-questions' || mode === 'confusing-all' || mode === 'roman-combos');
    if (!customSubsetIds && !isConfusingMode) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    if (customSubsetIds) {
      setText('practice-custom-banner-text', '🎯 Đang luyện riêng: ' + (customSubsetLabel || 'Nhóm câu đã chọn') + ' (' + filteredQuestions.length + ' câu)');
    } else {
      const lbl = mode === 'same-options'
        ? 'Các câu có bộ đáp án giống nhau'
        : mode === 'similar-questions'
        ? 'Các câu có đề bài gần giống nhau'
        : mode === 'roman-combos'
        ? 'Trọn bộ câu tổ hợp La Mã (i, ii, iii, iv)'
        : 'Tất cả câu dễ nhầm lẫn';
      setText('practice-custom-banner-text', '🎯 Chế độ chống nhầm: ' + lbl + ' (' + filteredQuestions.length + ' câu)');
    }
  }

  function rebuildFilteredQuestions() {
    const { storage, utils, conceptHelper } = SWTApp;
    const mode = utils.byId('practice-filter-mode')?.value || 'all';
    const topic = utils.byId('practice-filter-topic')?.value || 'all';
    const qMap = new Map(allQuestions.map((q) => [Number(q.id), q]));

    if (customSubsetIds) {
      if (Array.isArray(customSubsetOrder) && customSubsetOrder.length > 0) {
        filteredQuestions = customSubsetOrder
          .map((id) => qMap.get(Number(id)))
          .filter(Boolean);
      } else {
        filteredQuestions = allQuestions.filter((q) => customSubsetIds.has(q.id));
      }
      updateCustomBanner();
      return;
    }

    if (mode === 'fill-blank') {
      filteredQuestions = allQuestions.filter((q) =>
        Boolean(q.fillBlank) && (topic === 'all' || q.topic === topic)
      );
      updateCustomBanner();
      return;
    }

    if (mode === 'same-options' || mode === 'similar-questions' || mode === 'confusing-all' || mode === 'roman-combos') {
      const orderedIds = conceptHelper?.getConfusingQuestionIds?.(mode) || [];
      filteredQuestions = orderedIds
        .map((id) => qMap.get(Number(id)))
        .filter((q) => q && (topic === 'all' || q.topic === topic));
      updateCustomBanner();
      return;
    }

    filteredQuestions = allQuestions.filter((q) =>
      (topic === 'all' || q.topic === topic) && storage.matchesStatus(q.id, mode)
    );
    updateCustomBanner();
  }

  function buildClusterDeck(cluster, avoidFirstId) {
    const { utils } = SWTApp;
    const items = Array.isArray(cluster) ? cluster.slice() : [];
    if (!utils.byId('practice-shuffle-questions')?.checked) return items;
    const unmastered = items.filter((q) => recallFor(q.id) < REQUIRED_RECALLS);
    const mastered = items.filter((q) => recallFor(q.id) >= REQUIRED_RECALLS);
    if (unmastered.length === 0) {
      const shuffledAll = utils.shuffle(items);
      if (avoidFirstId != null && shuffledAll.length > 1 && shuffledAll[0].id === avoidFirstId) {
        const tmp = shuffledAll[0];
        shuffledAll[0] = shuffledAll[1];
        shuffledAll[1] = tmp;
      }
      return shuffledAll;
    }
    const shuffledUnmastered = utils.shuffle(unmastered);
    if (avoidFirstId != null && shuffledUnmastered.length > 1 && shuffledUnmastered[0].id === avoidFirstId) {
      const tmp = shuffledUnmastered[0];
      shuffledUnmastered[0] = shuffledUnmastered[1];
      shuffledUnmastered[1] = tmp;
    }
    return shuffledUnmastered.concat(mastered);
  }

  function handleShuffleQuestionsToggle() {
    const { utils } = SWTApp;
    if (clusterQuestions.length === 0) {
      buildPracticeDeck(null, false);
      return;
    }
    const currentQ = deck[index];
    if (!utils.byId('practice-shuffle-questions')?.checked) {
      deck = clusterQuestions.slice();
      const foundIdx = currentQ ? deck.findIndex((q) => q.id === currentQ.id) : 0;
      index = foundIdx >= 0 ? foundIdx : 0;
    } else if (currentQ) {
      const others = clusterQuestions.filter((q) => q.id !== currentQ.id);
      const unmasteredOthers = utils.shuffle(others.filter((q) => recallFor(q.id) < REQUIRED_RECALLS));
      const masteredOthers = others.filter((q) => recallFor(q.id) >= REQUIRED_RECALLS);
      deck = [currentQ].concat(unmasteredOthers, masteredOthers);
      index = 0;
    } else {
      deck = buildClusterDeck(clusterQuestions);
      index = 0;
    }
    if (utils.byId('practice-prev-btn')) utils.byId('practice-prev-btn').disabled = index <= 0;
    if (utils.byId('practice-next-btn')) utils.byId('practice-next-btn').disabled = deck.length === 0;
    updateClusterProgress();
  }

  function buildPracticeDeck(preserveId, shouldRefilter) {
    if (shouldRefilter || filteredQuestions.length === 0) {
      rebuildFilteredQuestions();
    }
    if (preserveId != null) {
      let sourceIndex = filteredQuestions.findIndex((q) => q.id === preserveId);
      if (sourceIndex < 0) {
        rebuildFilteredQuestions();
        sourceIndex = filteredQuestions.findIndex((q) => q.id === preserveId);
      }
      if (sourceIndex >= 0) clusterIndex = Math.floor(sourceIndex / CLUSTER_SIZE);
    }
    setClusterIndex(clusterIndex);
    clusterQuestions = questionsForCluster(clusterIndex);
    deck = buildClusterDeck(clusterQuestions);
    if (preserveId != null) {
      const foundIdx = deck.findIndex((q) => q.id === preserveId);
      index = foundIdx >= 0 ? foundIdx : 0;
    } else {
      const firstUnmastered = deck.findIndex((q) => recallFor(q.id) < REQUIRED_RECALLS);
      index = firstUnmastered >= 0 ? firstUnmastered : 0;
    }
    resetTurn();
    renderPractice();
  }

  function renderPractice() {
    const { byId, el, setText, setRichText, setHidden, renderImages, createOptionBtn } = SWTApp.utils;
    const optsEl = byId('practice-options');
    const fbEl = byId('practice-feedback');
    if (!optsEl) return;
    optsEl.replaceChildren();
    const actionIds = ['practice-prev-btn', 'practice-next-btn', 'practice-reveal-btn', 'practice-star-btn', 'practice-concept-btn'];
    updateClusterProgress();

    if (deck.length === 0) {
      setText('practice-counter', '0 / 0');
      setText('practice-slide-badge', 'Slide -');
      setText('practice-topic-badge', customSubsetIds ? 'Câu sai bài thi' : 'Trống');
      setText('practice-stem', 'Không có câu hỏi nào khớp bộ lọc hiện tại.');
      ['practice-multi-badge', 'practice-submit-multi-btn', 'practice-feedback'].forEach((id) => setHidden(id, true));
      setHidden('practice-knowledge-wrap', true);
      setHidden('practice-flip-hint', true);
      optsEl.hidden = true;
      renderImages(byId('practice-images'), []);
      setDisabledList(actionIds, true);
      updateQuickControls(null);
      SWTApp.aiChat?.syncContext?.();
      return;
    }

    setDisabledList(actionIds, false);
    setHidden('practice-flip-hint', false);
    const q = deck[index], rec = SWTApp.storage.getRecord(q.id), correctSet = new Set(q.correctKeys || []);
    const slotIdx = clusterSlotOf(q.id);
    const displayStep = (slotIdx >= 0 ? slotIdx : index) + 1;
    const totalSteps = clusterQuestions.length || deck.length;
    setText('practice-counter', displayStep + ' / ' + totalSteps);
    setText('practice-slide-badge', q.slideNumber ? 'Slide ' + q.slideNumber : '#' + q.id);
    setText('practice-topic-badge', q.topic || SWTApp.app?.getCourse().code || 'Môn học');
    setRichText('practice-stem', q.question);
    setHidden('practice-multi-badge', !q.isMulti);
    if (q.isMulti) setText('practice-multi-badge', 'Chọn ' + q.correctKeys.length + ' đáp án');

    const jump = byId('practice-jump-input');
    if (jump) { jump.max = String(totalSteps); jump.value = String(displayStep); }
    const starBtn = byId('practice-star-btn');
    if (starBtn) {
      starBtn.setAttribute('aria-pressed', String(rec.starred));
      starBtn.classList.toggle('is-starred', rec.starred);
      starBtn.classList.toggle('is-active', rec.starred);
    }
    renderImages(byId('practice-images'), q.images);
    if (q.fillBlank) {
      optsEl.appendChild(SWTApp.utils.createFillAnswerForm(q, {
        value: selectedKeys.values().next().value,
        disabled: graded,
        onInput: (value) => { selectedKeys = value.trim() ? new Set([value]) : new Set(); },
        onSubmit: (value) => {
          selectedKeys = new Set([value]);
          gradeCurrent();
        }
      }));
    } else {
      getDisplayedOptions(q).forEach((opt) =>
        optsEl.appendChild(createOptionBtn(opt, { selected: selectedKeys.has(opt.key), graded, isCorrectKey: correctSet.has(opt.key), disabled: graded }, () => selectOption(opt.key)))
      );
    }
    optsEl.hidden = false;
    if (byId('practice-reveal-btn')) byId('practice-reveal-btn').disabled = graded;
    updateQuickControls(q);

    const submitBtn = byId('practice-submit-multi-btn');
    if (submitBtn) { submitBtn.hidden = !q.isMulti || graded; submitBtn.disabled = selectedKeys.size === 0; }

    if (fbEl) {
      fbEl.replaceChildren();
      fbEl.hidden = !graded;
      fbEl.classList.toggle('is-correct', graded && !wasRevealed && lastCorrect);
      fbEl.classList.toggle('is-wrong', graded && (!lastCorrect || wasRevealed));
      if (graded) {
        const ans = q.fillBlank?.answer ?? q.correctKeys.join(', ');
        const msg = wasRevealed ? 'Đáp án đúng: ' + ans : lastCorrect ? 'Chính xác (' + ans + ')' : 'Chưa đúng — Đáp án đúng: ' + ans;
        fbEl.appendChild(el('strong', 'feedback-title', msg));
        const recall = recallFor(q.id);
        const recallText = wasRevealed
          ? 'Đã xem đáp án — câu này cần nhớ lại từ đầu.'
          : lastCorrect
            ? recall >= REQUIRED_RECALLS ? 'Đã thuộc câu này: 2/2 lượt đúng liên tiếp.' : 'Đã nhớ lần 1/2 — hãy trả lời đúng thêm một vòng.'
            : 'Trả lời sai — chuỗi nhớ của câu này trở về 0/2.';
        fbEl.appendChild(el('span', 'practice-recall-feedback', recallText));
        if (q.explanation) fbEl.appendChild(el('p', 'feedback-explanation', q.explanation));
      }
    }
    renderPracticeKnowledge(q);
    SWTApp.conceptHelper?.refreshIfOpen({
      button: byId('practice-concept-btn'),
      box: byId('practice-concept-box'),
      question: q,
      showDistinction: graded
    });

    if (byId('practice-prev-btn')) byId('practice-prev-btn').disabled = index <= 0;
    if (byId('practice-next-btn')) byId('practice-next-btn').disabled = false;
    const backAnswers = byId('practice-back-answers');
    backAnswers.replaceChildren();
    setRichText('practice-back-question', q.question);
    if (graded) {
      const answers = q.fillBlank
        ? [q.fillBlank.answer]
        : q.options.filter((option) => correctSet.has(option.key)).map((option) => option.key + '. ' + option.text);
      answers.forEach((answer) => {
        const line = el('div', 'practice-back-answer');
        SWTApp.utils.renderRichText(line, answer);
        backAnswers.appendChild(line);
      });
    }
    setText('practice-back-explanation', graded ? q.explanation : '');
    syncPracticeFlip();
    updateClusterProgress();
    SWTApp.aiChat?.syncContext?.();
  }

  function animatePracticeChange(direction) {
    const card = SWTApp.utils.byId('practice-question-card');
    if (!card || typeof card.animate !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    card.getAnimations().forEach((animation) => animation.cancel());
    card.animate(
      [
        { opacity: 0.72, transform: 'translate3d(' + (direction > 0 ? '14px' : '-14px') + ', 0, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' }
    );
  }

  function scrollQuestionIntoView() {
    const card = SWTApp.utils.byId('practice-question-card');
    if (!card) return;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    window.requestAnimationFrame(() => card.scrollIntoView({ block: 'start', behavior }));
  }

  function gradeCurrent() {
    if (graded || deck.length === 0 || selectedKeys.size === 0) return;
    const q = deck[index];
    const wasClusterComplete = clusterIsComplete();
    graded = true;
    wasRevealed = false;
    lastCorrect = SWTApp.utils.isCorrectAnswer(q, selectedKeys);
    SWTApp.storage.recordAnswer(q.id, lastCorrect);
    const nextRecall = lastCorrect ? Math.min(REQUIRED_RECALLS, recallFor(q.id) + 1) : 0;
    recallStreaks[String(q.id)] = SWTApp.storage.setPracticeRecall(q.id, nextRecall);
    renderPractice();
    if (!wasClusterComplete && clusterIsComplete()) {
      window.setTimeout(showClusterReview, 180);
    } else if (lastCorrect && SWTApp.utils.byId('practice-instant-next')?.checked) {
      clearAutoNext();
      autoNextTimer = window.setTimeout(() => goPractice(1), 650);
    }
  }

  function syncPracticeFlip() {
    const { byId } = SWTApp.utils;
    const inner = byId('practice-flip-inner');
    const changed = inner && inner.classList.contains('is-flipped') !== practiceFlipped;
    const previousHeight = inner?.getBoundingClientRect().height;
    if (changed) inner.getAnimations().forEach((animation) => animation.cancel());
    inner?.classList.toggle('is-flipped', practiceFlipped);
    const front = byId('practice-front');
    const back = byId('practice-back');
    if (front && back) {
      front.inert = practiceFlipped;
      back.inert = !practiceFlipped;
      front.setAttribute('aria-hidden', String(practiceFlipped));
      back.setAttribute('aria-hidden', String(!practiceFlipped));
    }
    byId('practice-flip-hint')?.setAttribute('aria-pressed', String(practiceFlipped));
    if (changed && previousHeight > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      inner.animate(
        [{ height: previousHeight + 'px' }, { height: inner.getBoundingClientRect().height + 'px' }],
        { duration: 280, easing: 'ease-in-out' }
      );
    }
    SWTApp.aiChat?.syncContext?.();
  }

  function flipPracticeCard() {
    if (deck.length === 0) return false;
    clearAutoNext();
    if (!graded) revealCurrent();
    else {
      practiceFlipped = !practiceFlipped;
      syncPracticeFlip();
    }
    return true;
  }

  function selectOption(key) {
    clearAutoNext();
    if (graded || deck.length === 0) return;
    if (deck[index].isMulti) {
      if (selectedKeys.has(key)) selectedKeys.delete(key); else selectedKeys.add(key);
      renderPractice();
    } else {
      selectedKeys = new Set([key]);
      gradeCurrent();
    }
  }

  function revealCurrent() {
    clearAutoNext();
    if (deck.length === 0) return;
    practiceFlipped = true;
    if (graded) { syncPracticeFlip(); return; }
    graded = wasRevealed = true;
    lastCorrect = false;
    SWTApp.storage.markRevealed(deck[index].id);
    recallStreaks[String(deck[index].id)] = SWTApp.storage.setPracticeRecall(deck[index].id, 0);
    renderPractice();
  }

  function goPractice(delta) {
    if (deck.length === 0) return;
    if (delta < 0) {
      const prev = index + delta;
      if (prev < 0) return;
      index = prev;
    } else if (delta > 0) {
      if (clusterIsComplete()) {
        const next = index + delta;
        if (next >= deck.length) {
          showClusterReview();
          return;
        }
        index = next;
      } else {
        let nextUnmastered = -1;
        for (let i = index + 1; i < deck.length; i += 1) {
          if (recallFor(deck[i].id) < REQUIRED_RECALLS) {
            nextUnmastered = i;
            break;
          }
        }
        if (nextUnmastered >= 0) {
          index = nextUnmastered;
        } else {
          const currentId = deck[index]?.id;
          deck = buildClusterDeck(clusterQuestions, currentId);
          const firstUnmastered = deck.findIndex((q) => recallFor(q.id) < REQUIRED_RECALLS);
          index = firstUnmastered >= 0 ? firstUnmastered : 0;
        }
      }
    }
    resetTurn();
    renderPractice();
    animatePracticeChange(delta);
  }

  function getLearnedQuestions() {
    return allQuestions.filter((question) => {
      if (recallFor(question.id) > 0) return true;
      const rec = SWTApp.storage.getRecord(question.id);
      return rec.mastery > 0 || rec.attempts > 0;
    });
  }

  function openLearnedExamDialog() {
    const learned = getLearnedQuestions();
    const minutes = Math.min(60, Math.max(5, learned.length));
    SWTApp.utils.setText('practice-learned-exam-count', String(learned.length));
    SWTApp.utils.setText(
      'practice-learned-exam-message',
      learned.length > 0
        ? 'Tạo đề ' + learned.length + ' câu trong ' + minutes + ' phút và chuyển sang Thi thử.'
        : 'Chưa có câu đã học. Hãy trả lời đúng ít nhất một câu trong cụm trước.'
    );
    const confirmButton = SWTApp.utils.byId('practice-confirm-learned-exam-btn');
    if (confirmButton) confirmButton.disabled = learned.length === 0;
    const dialog = SWTApp.utils.byId('practice-learned-exam-dialog');
    if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
    else dialog?.setAttribute('open', '');
  }

  function initMobileControls() {
    const settingsButton = SWTApp.utils.byId('practice-mobile-settings-btn');
    const toolbar = SWTApp.utils.byId('practice-toolbar');
    settingsButton?.addEventListener('click', () => {
      const isOpen = toolbar?.classList.toggle('is-mobile-open') || false;
      settingsButton.setAttribute('aria-expanded', String(isOpen));
    });

    document.querySelectorAll('#practice-learned-exam-btn, [data-learned-exam-trigger]').forEach((btn) => {
      btn.addEventListener('click', openLearnedExamDialog);
    });
    SWTApp.utils.byId('practice-confirm-learned-exam-btn')?.addEventListener('click', () => {
      const ids = getLearnedQuestions().map((question) => question.id);
      if (ids.length === 0 || !SWTApp.exam?.startWithQuestions(ids)) return;
      SWTApp.utils.byId('practice-learned-exam-dialog')?.close();
      SWTApp.app?.selectTab('tab-exam');
    });

    const card = SWTApp.utils.byId('practice-question-card');
    if (!card) return;
    let startX = 0, startY = 0, startTime = 0;
    card.addEventListener('touchstart', (event) => {
      if (event.touches.length !== 1 || document.querySelector('dialog[open]')) return;
      const touch = event.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
    }, { passive: true });
    card.addEventListener('touchend', (event) => {
      if (!startTime || event.changedTouches.length !== 1) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const elapsed = Date.now() - startTime;
      startTime = 0;
      if (elapsed > 700 || Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
      event.preventDefault();
      goPractice(dx < 0 ? 1 : -1);
    }, { passive: false });
    card.addEventListener('touchcancel', () => { startTime = 0; }, { passive: true });

    const clusterSlot = SWTApp.utils.byId('practice-cluster-slot');
    const clusterPanel = SWTApp.utils.byId('practice-cluster-panel');
    const practicePanel = SWTApp.utils.byId('panel-practice');
    const mobileQuery = window.matchMedia('(max-width: 39.999em)');
    let pinFrame = 0;

    const unpinCluster = () => {
      clusterPanel?.classList.remove('is-mobile-fixed');
      if (clusterSlot) clusterSlot.style.blockSize = '';
    };
    const syncPinnedCluster = () => {
      pinFrame = 0;
      if (!clusterSlot || !clusterPanel || practicePanel?.hidden || !mobileQuery.matches) {
        unpinCluster();
        return;
      }
      const isFixed = clusterPanel.classList.contains('is-mobile-fixed');
      const shouldFix = clusterSlot.getBoundingClientRect().top <= 0;
      if (shouldFix && !isFixed) {
        clusterSlot.style.blockSize = clusterPanel.getBoundingClientRect().height + 'px';
        clusterPanel.classList.add('is-mobile-fixed');
      } else if (!shouldFix && isFixed) {
        unpinCluster();
      } else if (isFixed) {
        clusterSlot.style.blockSize = clusterPanel.getBoundingClientRect().height + 'px';
      }
    };
    const queuePinnedCluster = () => {
      if (!pinFrame) pinFrame = window.requestAnimationFrame(syncPinnedCluster);
    };
    window.addEventListener('scroll', queuePinnedCluster, { passive: true });
    window.addEventListener('resize', queuePinnedCluster, { passive: true });
    if (typeof mobileQuery.addEventListener === 'function') mobileQuery.addEventListener('change', queuePinnedCluster);
    else mobileQuery.addListener(queuePinnedCluster);
    if (typeof ResizeObserver === 'function' && clusterPanel) new ResizeObserver(queuePinnedCluster).observe(clusterPanel);
    queuePinnedCluster();
  }

  function renderClusterReview() {
    const { byId, el, setText, renderRichText, renderImages } = SWTApp.utils;
    const list = byId('practice-cluster-review-list');
    if (!list) return;
    list.replaceChildren();
    const items = clusterQuestions.length > 0 ? clusterQuestions : deck;
    setText('practice-cluster-review-title', 'Tổng ôn cụm ' + (clusterIndex + 1));
    setText('practice-cluster-review-summary', items.length + '/' + items.length + ' câu đã đạt 2 lượt đúng liên tiếp. Đọc nhanh câu hỏi và đáp án trước khi sang cụm mới.');

    items.forEach((q, idx) => {
      const item = el('article', 'cluster-review-item');
      const heading = el('div', 'cluster-review-heading');
      heading.append(
        el('span', 'counter-pill', 'Câu ' + (clusterIndex * CLUSTER_SIZE + idx + 1) + ' · #' + q.id),
        el('span', 'badge badge-success', 'Thuộc 2/2')
      );
      const stem = el('div', 'cluster-review-question');
      renderRichText(stem, q.question);
      const images = el('div', 'question-images cluster-review-images');
      renderImages(images, q.images);
      const answer = el('div', 'cluster-review-answer');
      const correct = (q.options || []).filter((option) => (q.correctKeys || []).includes(option.key));
      const answerText = q.fillBlank?.answer ?? (correct.map((option) => option.key + '. ' + option.text).join(' · ') || q.correctKeys.join(', '));
      renderRichText(answer, 'Đáp án: ' + answerText);
      item.append(heading, stem);
      if (!images.hidden) item.appendChild(images);
      item.appendChild(answer);
      if (q.explanation) item.appendChild(el('p', 'cluster-review-explanation', q.explanation));
      list.appendChild(item);
    });

    const nextButton = byId('practice-review-next-btn');
    if (nextButton) nextButton.textContent = clusterIndex < totalClusters() - 1 ? 'Sang cụm ' + (clusterIndex + 2) : 'Hoàn tất toàn bộ';
  }

  function showClusterReview() {
    const dialog = SWTApp.utils.byId('practice-cluster-review-dialog');
    if (!dialog || dialog.open || !clusterIsComplete()) return;
    renderClusterReview();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function repeatCurrentCluster() {
    const items = clusterQuestions.length > 0 ? clusterQuestions : deck;
    SWTApp.storage.resetPracticeRecall(items.map((q) => q.id));
    items.forEach((q) => { recallStreaks[String(q.id)] = 0; });
    SWTApp.utils.byId('practice-cluster-review-dialog')?.close();
    buildPracticeDeck(null, false);
  }

  function advanceCluster() {
    const dialog = SWTApp.utils.byId('practice-cluster-review-dialog');
    dialog?.close();
    if (clusterIndex >= totalClusters() - 1) return;
    setClusterIndex(clusterIndex + 1);
    index = 0;
    buildPracticeDeck(null, false);
  }

  const isFlipped = () => SWTApp.utils.byId('fc-card')?.dataset.flipped === 'true';
  const setFlipped = (val) => {
    const c = SWTApp.utils.byId('fc-card');
    if (c) c.dataset.flipped = val ? 'true' : 'false';
    SWTApp.aiChat?.syncContext?.();
  };

  function buildFlashcardDeck() {
    const { byId } = SWTApp.utils;
    const topic = byId('fc-filter-topic')?.value || 'all', onlyUnmastered = Boolean(byId('fc-only-unmastered')?.checked);
    fcDeck = allQuestions.filter((q) => (topic === 'all' || q.topic === topic) && (!onlyUnmastered || SWTApp.storage.getRecord(q.id).mastery < 2));
    fcIndex = 0;
    setFlipped(false);
    renderFlashcard();
  }

  function renderFlashcard() {
    const { byId, el, setText, setRichText, renderRichText, renderImages } = SWTApp.utils;
    const preview = byId('fc-options-preview'), ansBox = byId('fc-answer-box');
    if (!preview || !ansBox) return;
    preview.replaceChildren();
    ansBox.replaceChildren();
    const btns = ['fc-flip-btn', 'fc-grade-hard', 'fc-grade-good', 'fc-grade-easy', 'fc-concept-btn'];

    if (fcDeck.length === 0) {
      setText('fc-counter', '0 / 0');
      setText('fc-stem', 'Đã thuộc hết các thẻ trong bộ lọc hiện tại. Tắt "Chỉ câu chưa thuộc" để ôn lại toàn bộ.');
      renderImages(byId('fc-images'), []);
      SWTApp.conceptHelper?.resetConceptBox(byId('fc-concept-btn'), byId('fc-concept-box'));
      setDisabledList(btns, true);
      SWTApp.aiChat?.syncContext?.();
      return;
    }

    setDisabledList(btns, false);
    if (fcIndex >= fcDeck.length) fcIndex = 0;
    const q = fcDeck[fcIndex];
    const rec = SWTApp.storage.getRecord(q.id);
    const correctSet = new Set(q.correctKeys || []);
    const tag = preview.tagName === 'UL' || preview.tagName === 'OL' ? 'li' : 'div';
    setText('fc-counter', fcIndex + 1 + ' / ' + fcDeck.length);
    setText('fc-slide-badge', q.slideNumber ? 'Slide ' + q.slideNumber : '#' + q.id);
    setText('fc-topic-badge', q.topic || SWTApp.app?.getCourse().code || 'Môn học');
    setRichText('fc-stem', (q.slideNumber ? '[Slide ' + q.slideNumber + '] ' : '') + q.question);
    renderImages(byId('fc-images'), q.images);

    const starBtn = byId('fc-star-btn');
    if (starBtn) {
      starBtn.setAttribute('aria-pressed', String(rec.starred));
      starBtn.classList.toggle('is-starred', rec.starred);
      starBtn.classList.toggle('is-active', rec.starred);
    }

    (q.options || []).forEach((opt) => {
      const optLine = el(tag, 'fc-option-line');
      renderRichText(optLine, opt.key + '. ' + opt.text);
      preview.appendChild(optLine);
      if (correctSet.has(opt.key)) {
        const correctLine = el('div', 'fc-correct-line is-correct');
        renderRichText(correctLine, opt.key + '. ' + opt.text);
        ansBox.appendChild(correctLine);
      }
    });
    if (q.fillBlank) ansBox.appendChild(el('div', 'fc-correct-line is-correct', q.fillBlank.answer));
    if (q.explanation) ansBox.appendChild(el('p', 'fc-explanation', q.explanation));
    SWTApp.aiChat?.syncContext?.();
  }

  function gradeCard(level) {
    if (fcDeck.length === 0) return;
    const card = fcDeck[fcIndex];
    SWTApp.storage.gradeFlashcard(card.id, level);
    if (level === 'hard') {
      fcDeck.splice(fcIndex, 1);
      fcDeck.splice(Math.min(fcDeck.length, fcIndex + 3), 0, card);
    } else if (level === 'good') {
      fcDeck.splice(fcIndex, 1);
      fcDeck.push(card);
    } else if (SWTApp.utils.byId('fc-only-unmastered')?.checked) fcDeck.splice(fcIndex, 1);
    else fcIndex = (fcIndex + 1) % Math.max(1, fcDeck.length);
    if (fcIndex >= fcDeck.length) fcIndex = 0;
    setFlipped(false);
    SWTApp.conceptHelper?.resetConceptBox(SWTApp.utils.byId('fc-concept-btn'), SWTApp.utils.byId('fc-concept-box'));
    renderFlashcard();
  }

  SWTApp.practice = {
    init(questions) {
      allQuestions = Array.isArray(questions) ? questions : [];
      const { byId } = SWTApp.utils;
      const hasConfusingPool = (SWTApp.conceptHelper?.getConfusingQuestionIds?.('confusing-all') || []).length > 0;
      const quickConfusingBtn = byId('practice-confusing-quick-btn');
      if (quickConfusingBtn) quickConfusingBtn.hidden = !hasConfusingPool;
      const hasRomanPool = (SWTApp.conceptHelper?.getConfusingQuestionIds?.('roman-combos') || []).length > 0;
      const hasFillBlank = allQuestions.some((q) => Boolean(q.fillBlank));
      ['practice-filter-mode', 'exam-source-select'].forEach((selId) => {
        const sel = byId(selId);
        if (!sel) return;
        ['same-options', 'similar-questions', 'confusing-all'].forEach((val) => {
          const opt = sel.querySelector(`option[value="${val}"]`);
          if (opt) opt.hidden = !hasConfusingPool;
        });
        const rOpt = sel.querySelector('option[value="roman-combos"]');
        if (rOpt) rOpt.hidden = !hasRomanPool;
        const fbOpt = sel.querySelector('option[value="fill-blank"]');
        if (fbOpt) fbOpt.hidden = !hasFillBlank;
        if ((!hasConfusingPool && ['same-options', 'similar-questions', 'confusing-all'].includes(sel.value)) || (!hasRomanPool && sel.value === 'roman-combos') || (!hasFillBlank && sel.value === 'fill-blank')) {
          sel.value = 'all';
        }
      });
      const prefs = SWTApp.storage.getPrefs();
      const practiceState = SWTApp.storage.getPracticeState();
      recallStreaks = practiceState.recallStreaks;
      clusterIndex = practiceState.clusterIndex;
      [
        ['practice-shuffle-questions', 'shuffleQuestions', handleShuffleQuestionsToggle],
        ['practice-shuffle-options', 'shuffleOptions', () => { optionCache.clear(); renderPractice(); }],
        ['practice-instant-next', 'instantNext', null],
        ['fc-only-unmastered', 'fcOnlyUnmastered', buildFlashcardDeck]
      ].forEach(([id, key, fn]) => {
        const node = byId(id);
        if (!node) return;
        node.checked = Boolean(prefs[key]);
        node.addEventListener('change', () => { SWTApp.storage.setPref(key, node.checked); if (fn) fn(); });
      });

      byId('practice-filter-mode')?.addEventListener('change', (e) => { customSubsetIds = null; customSubsetOrder = null; customSubsetLabel = ''; clusterIndex = 0; SWTApp.storage.setPracticeClusterIndex(0); SWTApp.storage.setPref('practiceFilterMode', e.target.value); buildPracticeDeck(null, true); });
      byId('practice-filter-topic')?.addEventListener('change', (e) => { customSubsetIds = null; customSubsetOrder = null; customSubsetLabel = ''; clusterIndex = 0; SWTApp.storage.setPracticeClusterIndex(0); SWTApp.storage.setPref('practiceFilterTopic', e.target.value); buildPracticeDeck(null, true); });
      byId('practice-confusing-quick-btn')?.addEventListener('click', () => {
        this.startConfusingMode('confusing-all');
      });
      byId('practice-exit-custom-btn')?.addEventListener('click', () => {
        customSubsetIds = null;
        customSubsetOrder = null;
        customSubsetLabel = '';
        if (byId('practice-filter-mode')) byId('practice-filter-mode').value = 'all';
        SWTApp.storage.setPref('practiceFilterMode', 'all');
        clusterIndex = 0;
        SWTApp.storage.setPracticeClusterIndex(0);
        buildPracticeDeck(null, true);
      });
      byId('practice-custom-exam-btn')?.addEventListener('click', () => {
        const ids = filteredQuestions.map((q) => q.id);
        if (ids.length > 0 && SWTApp.exam?.startWithQuestions(ids)) {
          SWTApp.app?.selectTab('tab-exam');
        }
      });
      byId('practice-submit-multi-btn')?.addEventListener('click', gradeCurrent);
      byId('practice-prev-btn')?.addEventListener('click', () => goPractice(-1));
      byId('practice-next-btn')?.addEventListener('click', () => goPractice(1));
      byId('practice-reveal-btn')?.addEventListener('click', revealCurrent);
      byId('practice-flip-hint')?.addEventListener('click', flipPracticeCard);
      const practiceCard = byId('practice-question-card');
      let pointerStart = null;
      practiceCard?.addEventListener('pointerdown', (event) => {
        pointerStart = { x: event.clientX, y: event.clientY };
      });
      practiceCard?.addEventListener('click', (event) => {
        if (event.target.closest('button, input, select, textarea, a, label, form, summary, [contenteditable], .q-concept-box, .practice-knowledge-wrap, .practice-quick-controls')) return;
        if (pointerStart && Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 12) return;
        if (window.getSelection()?.toString().trim()) return;
        flipPracticeCard();
      });
      byId('practice-star-btn')?.addEventListener('click', () => this.toggleStar());
      byId('practice-concept-btn')?.addEventListener('click', () => {
        clearAutoNext();
        if (!deck[index]) return;
        SWTApp.conceptHelper?.toggleConceptBox({
          button: byId('practice-concept-btn'),
          box: byId('practice-concept-box'),
          question: deck[index],
          showDistinction: graded
        });
      });
      document.querySelectorAll('[data-practice-answer-key]').forEach((button) => {
        button.addEventListener('click', () => selectOption(button.dataset.practiceAnswerKey));
      });
      byId('practice-review-repeat-btn')?.addEventListener('click', repeatCurrentCluster);
      byId('practice-review-next-btn')?.addEventListener('click', advanceCluster);
      byId('practice-open-cluster-picker-btn')?.addEventListener('click', openClusterPicker);
      byId('practice-cluster-status-filter')?.addEventListener('change', renderClusterPickerList);
      byId('practice-cluster-picker-list')?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-cluster-index]');
        if (button) renderClusterPickerDetail(Number(button.dataset.clusterIndex));
      });
      byId('practice-cluster-back-btn')?.addEventListener('click', renderClusterPickerList);
      byId('practice-cluster-question-list')?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-cluster-question-id]');
        if (!button) return;
        byId('practice-cluster-picker-dialog')?.close();
        buildPracticeDeck(Number(button.dataset.clusterQuestionId), false);
        scrollQuestionIntoView();
      });
      byId('practice-cluster-use-btn')?.addEventListener('click', () => usePickerCluster(false));
      byId('practice-cluster-restart-btn')?.addEventListener('click', () => usePickerCluster(true));
      byId('practice-cluster-exam-btn')?.addEventListener('click', examPickerCluster);
      initMobileControls();
      const jumpEl = byId('practice-jump-input');
      const applyJump = () => {
        const n = parseInt(jumpEl?.value || '', 10);
        if (!Number.isNaN(n) && clusterQuestions.length > 0) {
          const targetQ = clusterQuestions[Math.min(clusterQuestions.length - 1, Math.max(0, n - 1))];
          const targetIdx = targetQ ? deck.findIndex((q) => q.id === targetQ.id) : -1;
          if (targetIdx >= 0) { index = targetIdx; resetTurn(); renderPractice(); }
        }
      };
      jumpEl?.addEventListener('change', applyJump);
      jumpEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyJump(); jumpEl.blur(); } });
      byId('fc-filter-topic')?.addEventListener('change', (e) => { SWTApp.storage.setPref('fcFilterTopic', e.target.value); buildFlashcardDeck(); });
      const blurPointer = (e) => { if (e.detail > 0) e.currentTarget?.blur(); };
      byId('fc-flip-btn')?.addEventListener('click', (e) => { blurPointer(e); setFlipped(!isFlipped()); });
      byId('fc-star-btn')?.addEventListener('click', (e) => { e.stopPropagation(); this.toggleCardStar(); });
      byId('fc-concept-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!fcDeck[fcIndex]) return;
        SWTApp.conceptHelper?.toggleConceptBox({
          button: byId('fc-concept-btn'),
          box: byId('fc-concept-box'),
          question: fcDeck[fcIndex],
          showDistinction: isFlipped()
        });
      });
      byId('fc-card')?.addEventListener('click', (e) => { if (!e.target.closest('button, a, .q-concept-box')) setFlipped(!isFlipped()); });
      [['fc-grade-hard', 'hard'], ['fc-grade-good', 'good'], ['fc-grade-easy', 'easy']].forEach(([id, lv]) =>
        byId(id)?.addEventListener('click', (e) => { blurPointer(e); gradeCard(lv); })
      );
      buildPracticeDeck(null, true);
      buildFlashcardDeck();
    },
    refreshAll() {
      optionCache.clear();
      const practiceState = SWTApp.storage.getPracticeState();
      recallStreaks = practiceState.recallStreaks;
      clusterIndex = practiceState.clusterIndex;
      buildPracticeDeck(null, true);
      buildFlashcardDeck();
    },
    onTabActivated(tabId) {
      if (tabId === 'tab-practice') renderPractice();
      else if (tabId === 'tab-flashcard') {
        if (fcDeck.length === 0) buildFlashcardDeck();
        else if (SWTApp.utils.byId('fc-only-unmastered')?.checked) {
          fcDeck = fcDeck.filter((q) => SWTApp.storage.getRecord(q.id).mastery < 2);
          if (fcIndex >= fcDeck.length) fcIndex = 0;
          renderFlashcard();
        }
        SWTApp.aiChat?.syncContext?.();
      }
    },
    getActiveContext(tabId) {
      if (tabId === 'tab-flashcard') {
        const q = fcDeck[fcIndex] || null;
        if (!q) return { source: 'flashcard', question: null, status: 'free' };
        const flipped = isFlipped();
        return {
          source: 'flashcard',
          question: q,
          status: flipped ? 'flipped' : 'unanswered',
          selectedKeys: [],
          graded: flipped,
          flipped
        };
      }
      const q = deck[index] || null;
      if (!q) return { source: 'practice', question: null, status: 'free' };
      const selArr = Array.from(selectedKeys);
      let status = 'unanswered';
      if (graded) {
        status = wasRevealed ? 'flipped' : (lastCorrect ? 'correct' : 'wrong');
      } else if (selArr.length > 0) {
        status = 'selected';
      }
      return {
        source: 'practice',
        question: q,
        status,
        selectedKeys: selArr,
        graded,
        wasRevealed,
        lastCorrect,
        flipped: practiceFlipped
      };
    },
    startCustomSet(ids, label) {
      if (!Array.isArray(ids) || ids.length === 0) return;
      const cleanIds = Array.from(new Set(ids.map(Number).filter(Boolean)));
      customSubsetIds = new Set(cleanIds);
      customSubsetOrder = cleanIds;
      customSubsetLabel = label || 'Nhóm câu dễ nhầm';
      const { byId } = SWTApp.utils;
      if (byId('practice-filter-topic')) byId('practice-filter-topic').value = 'all';
      clusterIndex = 0;
      SWTApp.storage.setPracticeClusterIndex(0);
      index = 0;
      buildPracticeDeck(cleanIds[0], true);
      scrollQuestionIntoView();
    },
    startConfusingMode(mode) {
      const targetMode = mode || 'confusing-all';
      customSubsetIds = null;
      customSubsetOrder = null;
      customSubsetLabel = '';
      const { byId } = SWTApp.utils;
      if (byId('practice-filter-mode')) byId('practice-filter-mode').value = targetMode;
      if (byId('practice-filter-topic')) byId('practice-filter-topic').value = 'all';
      SWTApp.storage.setPref('practiceFilterMode', targetMode);
      clusterIndex = 0;
      SWTApp.storage.setPracticeClusterIndex(0);
      index = 0;
      buildPracticeDeck(null, true);
      scrollQuestionIntoView();
    },
    startRetrySet(ids) {
      this.startCustomSet(ids, 'Các câu sai bài thi');
    },
    openQuestion(id) {
      customSubsetIds = null;
      customSubsetOrder = null;
      customSubsetLabel = '';
      const { byId } = SWTApp.utils;
      if (!filteredQuestions.some((q) => q.id === id)) {
        if (byId('practice-filter-mode')) byId('practice-filter-mode').value = 'all';
        if (byId('practice-filter-topic')) byId('practice-filter-topic').value = 'all';
        rebuildFilteredQuestions();
      }
      buildPracticeDeck(id, false);
    },
    selectByNumber(num) {
      const key = ['A', 'B', 'C', 'D', 'E', 'F'][num - 1];
      const o = deck[index] && (deck[index].options || []).find((option) => String(option.key).toUpperCase() === key);
      if (o) { selectOption(o.key); return true; }
      return false;
    },
    selectByLetter(ch) { const o = deck[index] && getDisplayedOptions(deck[index]).find((x) => x.key.toUpperCase() === ch); if (o) { selectOption(o.key); return true; } return false; },
    submitOrNext() {
      if (!deck[index]) return false;
      if (!graded && deck[index].fillBlank) {
        SWTApp.utils.byId('practice-options')?.querySelector('.fill-answer-input')?.focus();
        return true;
      }
      if (!graded && deck[index].isMulti && selectedKeys.size > 0) { gradeCurrent(); return true; }
      if (!graded) return flipPracticeCard();
      if (graded) { goPractice(1); return true; }
      return false;
    },
    step: goPractice,
    reveal: revealCurrent,
    toggleStar() { if (deck[index]) { SWTApp.storage.toggleStar(deck[index].id); renderPractice(); } },
    flipCard() { if (fcDeck.length > 0) setFlipped(!isFlipped()); },
    isCardFlipped: isFlipped,
    gradeCard,
    stepCard(d) {
      if (fcDeck.length > 0) {
        fcIndex = Math.min(fcDeck.length - 1, Math.max(0, fcIndex + d));
        setFlipped(false);
        SWTApp.conceptHelper?.resetConceptBox(SWTApp.utils.byId('fc-concept-btn'), SWTApp.utils.byId('fc-concept-box'));
        renderFlashcard();
      }
    },
    toggleCardStar() {
      if (fcDeck[fcIndex]) {
        SWTApp.storage.toggleStar(fcDeck[fcIndex].id);
        renderFlashcard();
      }
    }
  };
})();
