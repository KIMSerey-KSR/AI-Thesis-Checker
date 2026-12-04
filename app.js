pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const state = {
    fileName: 'Untitled Document.pdf',
    language: 'en-US', // 'en-US' | 'km'
    pages: [],
    pageAnalyses: {},
    currentPage: 0,
    editorMode: 'highlight',
    activeFilter: 'all',
    activeIssueId: null,
    isAnalyzing: false
};

document.addEventListener('DOMContentLoaded', () => {
    setupDragAndDrop();

    document.addEventListener('click', (e) => {
        const wrapper = document.getElementById('exportDropdownWrapper');
        const menu = document.getElementById('exportMenu');
        if (wrapper && !wrapper.contains(e.target)) {
            menu.classList.add('hidden');
        }
    });

    const rawEditor = document.getElementById('rawDocumentEditor');
    rawEditor.addEventListener('input', () => {
        state.pages[state.currentPage] = rawEditor.value;
        updateStatsUI();
    });
});

function containsKhmer(text) {
    return /[\u1780-\u17FF]/.test(text);
}

function normalizeLanguageCode(langCode) {
    if (!langCode) return 'en-US';
    if (langCode === 'km-KH' || langCode === 'km') return 'km';
    return langCode;
}

function setLanguage(langCode) {
    const normalized = normalizeLanguageCode(langCode);
    state.language = normalized;
    const select = document.getElementById('languageSelect');
    if (select) select.value = normalized;
}

async function handleLanguageChange() {
    const select = document.getElementById('languageSelect');
    setLanguage(select.value);

    if (state.pages.length > 0) {
        state.pageAnalyses = {};
        await runProofreadAnalysis();
    }
}

function setupDragAndDrop() {
    const dropZone = document.getElementById('dropZone');
    const fileInput = document.getElementById('pdfFileInput');

    dropZone.addEventListener('click', (e) => {
        if (e.target.tagName !== 'BUTTON') {
            fileInput.click();
        }
    });

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('border-brand-500', 'bg-brand-50/40');
    });

    dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('border-brand-500', 'bg-brand-50/40');
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('border-brand-500', 'bg-brand-50/40');
        const files = e.dataTransfer.files;
        if (files && files.length > 0) {
            handleFileSelection(files[0]);
        }
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
            handleFileSelection(e.target.files[0]);
        }
    });
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');

    const styles = {
        info: 'bg-slate-900 text-white border-slate-700',
        success: 'bg-emerald-600 text-white border-emerald-500',
        error: 'bg-red-600 text-white border-red-500',
        warning: 'bg-amber-500 text-white border-amber-400'
    };

    const icons = {
        info: 'fa-circle-info',
        success: 'fa-circle-check',
        error: 'fa-circle-exclamation',
        warning: 'fa-triangle-exclamation'
    };

    toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg border text-sm font-medium transition-all duration-300 transform translate-y-2 opacity-0 ${styles[type] || styles.info}`;
    toast.innerHTML = `<i class="fa-solid ${icons[type] || icons.info}"></i><span>${escapeHtml(message)}</span>`;

    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.remove('translate-y-2', 'opacity-0');
    });

    setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-2');
        setTimeout(() => toast.remove(), 300);
    }, 3800);
}

async function handleFileSelection(file) {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
        showToast('Please upload a valid PDF (.pdf) file.', 'error');
        return;
    }

    state.fileName = file.name;
    switchToWorkspace();
    setLoading(true, 'Extracting text from PDF...', 'Reading pages and reconstructing paragraphs.');

    try {
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        const numPages = pdf.numPages;
        const extractedPages = [];

        for (let pageNum = 1; pageNum <= numPages; pageNum++) {
            const page = await pdf.getPage(pageNum);
            const textContent = await page.getTextContent();
            const pageText = reconstructPageText(textContent.items);
            extractedPages.push(pageText);
        }

        const fullText = extractedPages.join('').trim();
        if (fullText.length === 0) {
            setLoading(false);
            showToast('This PDF appears to be scanned or image-only with no selectable text.', 'error');
            state.pages = ['[No selectable text found in this PDF. Please upload a text-based PDF or paste your text directly.]'];
            state.currentPage = 0;
            state.pageAnalyses = {};
            renderWorkspace();
            return;
        }

        if (containsKhmer(fullText)) {
            setLanguage('km');
            showToast('Khmer script detected — using free local Khmer checker.', 'info');
        } else {
            setLanguage('en-US');
        }

        state.pages = extractedPages;
        state.currentPage = 0;
        state.pageAnalyses = {};
        renderWorkspace();
        await runProofreadAnalysis();

    } catch (err) {
        console.error('PDF parsing error:', err);
        setLoading(false);
        showToast('Failed to read the PDF file. It may be corrupted or password-protected.', 'error');
        resetApp();
    }
}

function reconstructPageText(items) {
    if (!items || items.length === 0) return '';
    let lines = [];
    let currentLine = '';
    let lastY = null;

    for (const item of items) {
        const str = item.str;
        if (!str && !item.hasEOL) continue;

        const currentY = item.transform ? item.transform[5] : null;
        if (lastY !== null && currentY !== null && Math.abs(currentY - lastY) > 6) {
            lines.push(currentLine.trim());
            currentLine = str;
        } else {
            const isKhmerChunk = containsKhmer(currentLine.slice(-1) + str.slice(0, 1));
            if (currentLine && !currentLine.endsWith(' ') && !str.startsWith(' ') && !isKhmerChunk) {
                currentLine += ' ';
            }
            currentLine += str;
        }
        lastY = currentY;
    }
    if (currentLine.trim()) {
        lines.push(currentLine.trim());
    }

    let result = '';
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) {
            result += '\n\n';
            continue;
        }
        if (result.endsWith('-')) {
            result = result.slice(0, -1) + line;
        } else if (result.length > 0 && !result.endsWith('\n')) {
            const prevEndsSentence = /[.!?។]$/.test(result.trim());
            const currStartsCap = /^[A-Z0-9"']/.test(line);
            if (prevEndsSentence && (currStartsCap || containsKhmer(line)) && line.length > 35) {
                result += '\n\n' + line;
            } else {
                const joiner = containsKhmer(line) ? '' : ' ';
                result += joiner + line;
            }
        } else {
            result += line;
        }
    }
    return result.trim();
}

function loadSamplePDF(lang = 'en-US') {
    setLanguage(lang);

    if (normalizeLanguageCode(lang) === 'km') {
        state.fileName = 'គំរូរបាយការណ៍គម្រោង_Khmer.pdf';
        state.pages = [
            `សេចក្តីផ្តើម និងទិដ្ឋភាពទូទៅនៃគម្រោង\n\nក្រុមការងាររបស់យើងមានសេចក្តីសោមនស្សរីករាយក្នុងការបង្ហាញអំពីយុទ្ធសាស្ត្រអភិវឌ្ឍន៍ឌីជីថលថ្មីសម្រាប់ត្រីមាសខាងមុខ ។ ក្នុងរយៈពេលប្រាំមួយខែកន្លងមកនេះ យើងបានធ្វើការស្រាវជ្រាវយ៉ាងល្អិតល្អន់ទៅលើតម្រូវការរបស់អ្នកប្រើប្រាស់ និងនិន្នាការទីផ្សារបច្ចុប្បន្ន។\n\nទោះជាយ៉ាងណាក៏ដោយ យើងនៅតែជួបប្រទះបញ្ហាប្រឈមមួយចំនួននៅក្នុងដំណើរការការងារប្រចាំថ្ងៃ ដូចជាការប្រើប្រាស់ពាក្យពេចន៍ និងអក្ខរាវិរុទ្ធមិនទាន់មានភាពឯកភាពគ្នានៅឡើយ  ។ ការកែលម្អប្រព័ន្ធត្រួតពិនិត្យអត្ថបទនឹងជួយបង្កើនប្រសិទ្ធភាពការងារ និងភាពត្រឹមត្រូវនៃឯកសារផ្លូវការរបស់ស្ថាប័ន។`
        ];
    } else {
        state.fileName = 'Quarterly_Project_Proposal_Draft.pdf';
        state.pages = [
            `Executive Sumary & Project Overview\n\nOur team are excited to present the new digital transformation strategy for the upcoming fiscal quarter. Over the past six monthes, we have conducted extensive research into customer behavior and market trends. However, there is several critical bottlenecks in our current workflow that prevents us from scaling efficiently.\n\nFirst, our internal communication tools is fragmented across multiple platforms. This lead to frequent misunderstandings and delayed deliverables. By consolidating our operations into a unified cloud workspace, we can significantly improve team productivity and reduce operational overhead.\n\nFurthermore, we must ensure that all client-facing documentation are thoroughly reviewed before publication. A single embarassing typo can undermine our credibility and negatively impact client trust. Implementing an automated proofreading workflow will help us maintain the highest standards of professionalism.`,
            `Budget Allocation & Implementation Timeline\n\nThe total estimated budget for this initiative is $45,000, which cover software licensing, staff training, and infrastructure upgrades. We believes that the return on investment will be realized within the first eight months of deployment.\n\nDuring Phase One, the engineering department will migrate existing databases to the new server architecture. Their going to need approximately three weeks to complete this transition without disrupting daily business operations. Once the migration is finalized, all employees will attend mandatory onboarding workshops.\n\nIn conclusion, this proposal offers a practical and cost-effective solution to our most pressing operational challenges. We look forward to discussing these recommendations with the executive board and receiving your approval to proceed.`
        ];
    }

    state.currentPage = 0;
    state.pageAnalyses = {};
    switchToWorkspace();
    renderWorkspace();
    runProofreadAnalysis();
}

function submitDirectText() {
    const input = document.getElementById('directTextInput').value.trim();
    if (!input) {
        showToast('Please enter or paste some text first.', 'warning');
        return;
    }

    if (containsKhmer(input)) {
        setLanguage('km');
    } else {
        setLanguage('en-US');
    }

    state.fileName = state.language === 'km' ? 'Khmer_Text_Document.txt' : 'Pasted_Text_Document.txt';
    state.pages = [input];
    state.currentPage = 0;
    state.pageAnalyses = {};
    switchToWorkspace();
    renderWorkspace();
    runProofreadAnalysis();
}

// ==========================================
// PROOFREADING ENGINE (ENGLISH API + LOCAL KHMER)
// ==========================================
async function runProofreadAnalysis() {
    const pageIdx = state.currentPage;
    const text = state.pages[pageIdx];

    if (!text || text.trim().length < 2) {
        showToast('Not enough text on this page to analyze.', 'warning');
        return;
    }

    if (state.isAnalyzing) return;
    state.isAnalyzing = true;

    const langToSend = normalizeLanguageCode(state.language);

    if (langToSend === 'km') {
        setLoading(true, `Checking Khmer Page ${pageIdx + 1}...`, 'Running free local Khmer punctuation, spacing & repetition check.');
        try {
            const cleanText = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, ' ');
            const issues = analyzeKhmerTextLocally(cleanText, pageIdx);
            const wordCount = countWords(cleanText);
            const errorRatio = issues.length / Math.max(1, wordCount);
            const computedScore = Math.max(40, Math.min(100, Math.round(100 - errorRatio * 200)));

            state.pageAnalyses[pageIdx] = {
                clarityScore: computedScore,
                issues
            };

            showToast(`Khmer check complete: ${issues.length} suggestion${issues.length === 1 ? '' : 's'} found.`, 'success');
        } catch (err) {
            console.error('Khmer check error:', err);
            showToast('Could not analyze Khmer text.', 'error');
        } finally {
            state.isAnalyzing = false;
            setLoading(false);
            renderWorkspace();
        }
        return;
    }

    // English check via LanguageTool Free API
    setLoading(true, `Proofreading Page ${pageIdx + 1} (English)...`, 'Checking spelling, grammar, and style via LanguageTool Free API.');

    try {
        const cleanText = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, ' ').trim();
        if (!cleanText) {
            throw new Error('No readable characters found to check.');
        }

        const textToCheck = cleanText.slice(0, 19500);
        if (cleanText.length > 19500) {
            showToast('Page truncated to 19,500 characters for free tier check.', 'warning');
        }

        const params = new URLSearchParams();
        params.append('text', textToCheck);
        params.append('language', 'en-US');

        const response = await fetch('https://api.languagetool.org/v2/check', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json'
            },
            body: params.toString()
        });

        if (response.status === 429) {
            throw new Error('Rate limit reached. Please wait 30 seconds and try again.');
        }
        if (!response.ok) {
            let detail = '';
            try {
                const errJson = await response.json();
                detail = errJson.message ? ` — ${errJson.message}` : '';
            } catch (_) {}
            throw new Error(`LanguageTool API error (${response.status})${detail}`);
        }

        const data = await response.json();
        const matches = data.matches || [];
        const validIssues = [];

        matches.forEach((match, idx) => {
            if (!match.replacements || match.replacements.length === 0) return;

            const exactOriginal = textToCheck.slice(match.offset, match.offset + match.length);
            const topSuggestion = match.replacements[0].value;

            if (!exactOriginal || !topSuggestion || exactOriginal === topSuggestion) return;

            const issueType = (match.rule?.issueType || '').toLowerCase();
            const catId = (match.rule?.category?.id || '').toUpperCase();

            let mappedCategory = 'grammar';
            if (issueType === 'misspelling' || catId === 'TYPOS') {
                mappedCategory = 'spelling';
            } else if (issueType === 'style' || issueType === 'locale-violation' || catId === 'STYLE' || catId === 'REDUNDANCY') {
                mappedCategory = 'style';
            }

            validIssues.push({
                id: `issue-${pageIdx}-${Date.now()}-${idx}`,
                category: mappedCategory,
                offset: match.offset,
                length: match.length,
                original: exactOriginal,
                suggestion: topSuggestion,
                explanation: match.message || match.shortMessage || 'Suggested correction.',
                status: 'pending'
            });
        });

        const wordCount = countWords(textToCheck);
        const errorRatio = validIssues.length / Math.max(1, wordCount);
        const computedScore = Math.max(40, Math.min(100, Math.round(100 - errorRatio * 250)));

        state.pageAnalyses[pageIdx] = {
            clarityScore: computedScore,
            issues: validIssues
        };

        showToast(`Analysis complete: ${validIssues.length} suggestion${validIssues.length === 1 ? '' : 's'} found.`, 'success');

    } catch (error) {
        console.error('Proofreading error:', error);
        showToast(error.message || 'Could not connect to LanguageTool API.', 'error');
        if (!state.pageAnalyses[pageIdx]) {
            state.pageAnalyses[pageIdx] = { clarityScore: 0, issues: [] };
        }
    } finally {
        state.isAnalyzing = false;
        setLoading(false);
        renderWorkspace();
    }
}

// Free client-side Khmer checker (zero API keys, zero 400 errors)
function analyzeKhmerTextLocally(text, pageIdx) {
    const issues = [];
    const seenRanges = [];

    function addMatch(start, end, category, suggestion, explanation) {
        if (start < 0 || end <= start || end > text.length) return;
        const overlaps = seenRanges.some(r => start < r.end && end > r.start);
        if (overlaps) return;

        const original = text.slice(start, end);
        if (original === suggestion) return;

        seenRanges.push({ start, end });
        issues.push({
            id: `issue-${pageIdx}-${Date.now()}-${issues.length}`,
            category,
            offset: start,
            length: end - start,
            original,
            suggestion,
            explanation,
            status: 'pending'
        });
    }

    // 1. Space before Khmer sentence-ending punctuation (។, ៕, ៖)
    const spaceBeforeKhmerPunct = / +([។៕៖])/g;
    let m;
    while ((m = spaceBeforeKhmerPunct.exec(text)) !== null) {
        addMatch(
            m.index,
            m.index + m[0].length,
            'grammar',
            m[1],
            'Remove extra space before Khmer punctuation mark (ដកឃ្លាលើសមុនវណ្ណយុត្តខ្មែរ)។'
        );
    }

    // 2. Repeated spaces inside a line (2 or more spaces)
    const doubleSpaces = / {2,}/g;
    while ((m = doubleSpaces.exec(text)) !== null) {
        addMatch(
            m.index,
            m.index + m[0].length,
            'grammar',
            ' ',
            'Multiple consecutive spaces found; use a single space (មានដកឃ្លាជាប់គ្នាច្រើនពេក)។'
        );
    }

    // 3. Adjacent duplicate Khmer word tokens via Intl.Segmenter
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const segmenter = new Intl.Segmenter('km', { granularity: 'word' });
        const tokens = Array.from(segmenter.segment(text));
        let prevWord = null;

        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (!tok.isWordLike || !containsKhmer(tok.segment)) {
                if (!/\s/.test(tok.segment)) prevWord = null;
                continue;
            }

            if (prevWord && prevWord.segment === tok.segment && tok.segment.length >= 2) {
                const start = prevWord.index;
                const end = tok.index + tok.segment.length;
                addMatch(
                    start,
                    end,
                    'style',
                    tok.segment,
                    'Repeated Khmer word detected; confirm if intentional or use ៗ (ពាក្យដដែលជាប់គ្នា)។'
                );
                prevWord = null;
            } else {
                prevWord = tok;
            }
        }
    }

    return issues.sort((a, b) => a.offset - b.offset);
}

function countWords(text) {
    const trimmed = text.trim();
    if (!trimmed) return 0;

    if (typeof Intl !== 'undefined' && Intl.Segmenter && containsKhmer(trimmed)) {
        const segmenter = new Intl.Segmenter('km', { granularity: 'word' });
        let count = 0;
        for (const seg of segmenter.segment(trimmed)) {
            if (seg.isWordLike) count++;
        }
        return count;
    }
    return trimmed.split(/\s+/).length;
}

// ==========================================
// RENDERING & UI UPDATES
// ==========================================
function switchToWorkspace() {
    document.getElementById('uploadSection').classList.add('hidden');
    document.getElementById('workspaceSection').classList.remove('hidden');
    document.getElementById('headerActions').classList.remove('hidden');
    document.getElementById('headerActions').classList.add('flex');
}

function resetApp() {
    state.pages = [];
    state.pageAnalyses = {};
    state.currentPage = 0;
    state.activeIssueId = null;
    document.getElementById('pdfFileInput').value = '';
    document.getElementById('uploadSection').classList.remove('hidden');
    document.getElementById('workspaceSection').classList.add('hidden');
    document.getElementById('headerActions').classList.add('hidden');
    document.getElementById('headerActions').classList.remove('flex');
}

function setLoading(isLoading, title = '', subtitle = '') {
    const overlay = document.getElementById('loadingOverlay');
    if (isLoading) {
        document.getElementById('loadingTitle').textContent = title;
        document.getElementById('loadingSubtitle').textContent = subtitle;
        overlay.classList.remove('hidden');
    } else {
        overlay.classList.add('hidden');
    }
}

function renderWorkspace() {
    document.getElementById('docTitle').textContent = state.fileName;
    updatePaginationUI();
    updateStatsUI();
    renderDocumentContent();
    renderSuggestionsSidebar();
}

function updatePaginationUI() {
    const total = state.pages.length;
    const current = state.currentPage + 1;
    document.getElementById('pageIndicator').textContent = `Page ${current} of ${total}`;
    document.getElementById('prevPageBtn').disabled = state.currentPage === 0;
    document.getElementById('nextPageBtn').disabled = state.currentPage >= total - 1;
}

async function changePage(delta) {
    const nextIdx = state.currentPage + delta;
    if (nextIdx < 0 || nextIdx >= state.pages.length) return;
    state.currentPage = nextIdx;
    state.activeIssueId = null;
    renderWorkspace();

    if (!state.pageAnalyses[nextIdx]) {
        await runProofreadAnalysis();
    }
}

function setEditorMode(mode) {
    state.editorMode = mode;
    const hlBtn = document.getElementById('viewModeHighlightBtn');
    const editBtn = document.getElementById('viewModeEditBtn');
    const hlView = document.getElementById('highlightedDocumentView');
    const rawEditor = document.getElementById('rawDocumentEditor');

    if (mode === 'highlight') {
        hlBtn.className = 'px-2.5 py-1 rounded-md bg-white text-slate-900 shadow-2xs transition';
        editBtn.className = 'px-2.5 py-1 rounded-md text-slate-600 hover:text-slate-900 transition';
        hlView.classList.remove('hidden');
        rawEditor.classList.add('hidden');
        renderDocumentContent();
    } else {
        editBtn.className = 'px-2.5 py-1 rounded-md bg-white text-slate-900 shadow-2xs transition';
        hlBtn.className = 'px-2.5 py-1 rounded-md text-slate-600 hover:text-slate-900 transition';
        rawEditor.value = state.pages[state.currentPage] || '';
        hlView.classList.add('hidden');
        rawEditor.classList.remove('hidden');
    }
}

function updateStatsUI() {
    const allText = state.pages.join(' ').trim();
    const wordCount = countWords(allText);
    document.getElementById('statWords').textContent = wordCount.toLocaleString();
    document.getElementById('statPages').textContent = state.pages.length;

    let pendingCount = 0;
    let totalScore = 0;
    let scoredPages = 0;

    Object.values(state.pageAnalyses).forEach(analysis => {
        if (analysis && Array.isArray(analysis.issues)) {
            pendingCount += analysis.issues.filter(i => i.status === 'pending').length;
        }
        if (analysis && typeof analysis.clarityScore === 'number' && analysis.clarityScore > 0) {
            const acceptedCount = analysis.issues.filter(i => i.status === 'accepted').length;
            const adjustedScore = Math.min(100, analysis.clarityScore + acceptedCount * 2);
            totalScore += adjustedScore;
            scoredPages++;
        }
    });

    document.getElementById('statIssues').textContent = pendingCount;

    const scoreEl = document.getElementById('statScore');
    const labelEl = document.getElementById('statScoreLabel');
    if (scoredPages > 0) {
        const avg = Math.round(totalScore / scoredPages);
        scoreEl.textContent = `${avg}/100`;
        if (avg >= 90) {
            labelEl.textContent = 'Excellent';
            labelEl.className = 'text-xs font-semibold text-emerald-600';
        } else if (avg >= 75) {
            labelEl.textContent = 'Good';
            labelEl.className = 'text-xs font-semibold text-blue-600';
        } else {
            labelEl.textContent = 'Needs Polish';
            labelEl.className = 'text-xs font-semibold text-amber-600';
        }
    } else {
        scoreEl.textContent = '--';
        labelEl.textContent = '';
    }
}

function renderDocumentContent() {
    const container = document.getElementById('highlightedDocumentView');
    const rawEditor = document.getElementById('rawDocumentEditor');
    const text = state.pages[state.currentPage] || '';
    rawEditor.value = text;

    const analysis = state.pageAnalyses[state.currentPage];
    if (!analysis || !analysis.issues || analysis.issues.length === 0) {
        container.textContent = text;
        return;
    }

    const matches = [];
    let searchCursor = 0;

    analysis.issues.forEach(issue => {
        if (issue.status === 'ignored') return;

        const targetPhrase = issue.status === 'accepted' ? issue.suggestion : issue.original;
        if (!targetPhrase) return;

        let idx = -1;
        if (text.slice(issue.offset, issue.offset + targetPhrase.length) === targetPhrase) {
            idx = issue.offset;
        } else {
            idx = text.indexOf(targetPhrase, searchCursor);
            if (idx === -1) idx = text.indexOf(targetPhrase);
        }

        if (idx !== -1) {
            const end = idx + targetPhrase.length;
            const overlaps = matches.some(m => (idx < m.end && end > m.start));
            if (!overlaps) {
                matches.push({ start: idx, end: end, issue: issue });
                searchCursor = end;
            }
        }
    });

    matches.sort((a, b) => a.start - b.start);

    container.innerHTML = '';
    let lastIdx = 0;

    matches.forEach(match => {
        if (match.start > lastIdx) {
            container.appendChild(document.createTextNode(text.slice(lastIdx, match.start)));
        }

        const span = document.createElement('span');
        const iss = match.issue;
        const isAccepted = iss.status === 'accepted';
        const isActive = state.activeIssueId === iss.id;

        span.id = `hl-${iss.id}`;
        span.textContent = text.slice(match.start, match.end);
        span.className = `hl-span ${isAccepted ? 'hl-accepted' : `hl-${iss.category}`} ${isActive ? 'active-hl' : ''}`;
        span.title = isAccepted ? `Corrected from "${iss.original}"` : `${iss.category.toUpperCase()}: ${iss.suggestion}`;
        span.onclick = () => focusIssueCard(iss.id);

        container.appendChild(span);
        lastIdx = match.end;
    });

    if (lastIdx < text.length) {
        container.appendChild(document.createTextNode(text.slice(lastIdx)));
    }
}

function renderSuggestionsSidebar() {
    const listEl = document.getElementById('suggestionsList');
    const pendingBadge = document.getElementById('pendingBadge');
    const acceptAllBtn = document.getElementById('acceptAllBtn');

    const analysis = state.pageAnalyses[state.currentPage];
    const allIssues = analysis ? analysis.issues : [];
    const pendingIssues = allIssues.filter(i => i.status === 'pending');

    pendingBadge.textContent = pendingIssues.length;

    if (pendingIssues.length > 0) {
        acceptAllBtn.classList.remove('hidden');
    } else {
        acceptAllBtn.classList.add('hidden');
    }

    const visibleIssues = allIssues.filter(issue => {
        if (issue.status === 'ignored') return false;
        if (state.activeFilter === 'all') return true;
        return issue.category === state.activeFilter;
    });

    if (visibleIssues.length === 0) {
        listEl.innerHTML = `
            <div class="h-full flex flex-col items-center justify-center text-center py-12 px-4">
                <div class="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mb-3">
                    <i class="fa-solid fa-check text-xl"></i>
                </div>
                <h4 class="text-sm font-semibold text-slate-900">Looking great!</h4>
                <p class="text-xs text-slate-500 mt-1 max-w-[230px]">
                    ${allIssues.length === 0
                        ? 'No spelling, grammar, or formatting issues detected on this page.'
                        : 'All suggestions in this view have been resolved.'}
                </p>
            </div>
        `;
        return;
    }

    listEl.innerHTML = '';

    visibleIssues.forEach(issue => {
        const isAccepted = issue.status === 'accepted';
        const isActive = state.activeIssueId === issue.id;

        const categoryConfig = {
            spelling: { label: 'Spelling', badge: 'bg-red-100 text-red-700 border-red-200', dot: 'bg-red-500' },
            grammar: { label: 'Grammar', badge: 'bg-amber-100 text-amber-800 border-amber-200', dot: 'bg-amber-500' },
            style: { label: 'Word Choice', badge: 'bg-blue-100 text-blue-700 border-blue-200', dot: 'bg-blue-500' }
        }[issue.category] || { label: 'Grammar', badge: 'bg-amber-100 text-amber-800', dot: 'bg-amber-500' };

        const card = document.createElement('div');
        card.id = `card-${issue.id}`;
        card.className = `p-3.5 rounded-xl border transition-all cursor-pointer ${
            isAccepted
                ? 'bg-emerald-50/40 border-emerald-200 opacity-85'
                : isActive
                    ? 'bg-brand-50/30 border-brand-400 ring-2 ring-brand-500/20 shadow-xs'
                    : 'bg-white border-slate-200 hover:border-slate-300 shadow-2xs'
        }`;

        card.onclick = (e) => {
            if (e.target.closest('button')) return;
            highlightTextSpan(issue.id);
        };

        card.innerHTML = `
            <div class="flex items-center justify-between gap-2 mb-2">
                <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${categoryConfig.badge}">
                    <span class="w-1.5 h-1.5 rounded-full ${categoryConfig.dot}"></span>
                    ${categoryConfig.label}
                </span>
                ${isAccepted ? '<span class="text-xs font-semibold text-emerald-600 flex items-center gap-1"><i class="fa-solid fa-circle-check"></i> Applied</span>' : ''}
            </div>

            <div class="flex flex-wrap items-center gap-2 text-sm my-2 bg-slate-50 p-2.5 rounded-lg border border-slate-100 khmer-text">
                <span class="line-through text-red-600/90 bg-red-50 px-1.5 py-0.5 rounded font-medium break-words">${escapeHtml(issue.original)}</span>
                <i class="fa-solid fa-arrow-right text-slate-400 text-xs"></i>
                <span class="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-semibold break-words">${escapeHtml(issue.suggestion)}</span>
            </div>

            <p class="text-xs text-slate-600 leading-relaxed mb-3 khmer-text">
                ${escapeHtml(issue.explanation)}
            </p>

            ${!isAccepted ? `
                <div class="flex items-center gap-2">
                    <button onclick="acceptCorrection('${issue.id}')" class="flex-1 py-1.5 px-3 bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold rounded-lg transition flex items-center justify-center gap-1.5">
                        <i class="fa-solid fa-check"></i> Accept
                    </button>
                    <button onclick="ignoreCorrection('${issue.id}')" class="py-1.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-medium rounded-lg transition">
                        Ignore
                    </button>
                </div>
            ` : ''}
        `;

        listEl.appendChild(card);
    });
}

function filterSuggestions(category) {
    state.activeFilter = category;
    document.querySelectorAll('.filter-pill').forEach(btn => {
        btn.className = 'filter-pill px-2.5 py-1 rounded-md font-medium text-slate-600 hover:bg-slate-100 transition';
    });
    const activeBtn = document.getElementById(`filter-${category}`);
    if (activeBtn) {
        activeBtn.className = 'filter-pill px-2.5 py-1 rounded-md font-medium bg-slate-800 text-white transition';
    }
    renderSuggestionsSidebar();
}

function acceptCorrection(issueId) {
    const analysis = state.pageAnalyses[state.currentPage];
    if (!analysis) return;

    const issue = analysis.issues.find(i => i.id === issueId);
    if (!issue || issue.status !== 'pending') return;

    const currentText = state.pages[state.currentPage];
    if (currentText.includes(issue.original)) {
        state.pages[state.currentPage] = currentText.replace(issue.original, issue.suggestion);
        issue.status = 'accepted';
        renderWorkspace();
        showToast('Correction applied.', 'success');
    } else {
        issue.status = 'ignored';
        renderWorkspace();
        showToast('Original phrase was already modified.', 'info');
    }
}

function ignoreCorrection(issueId) {
    const analysis = state.pageAnalyses[state.currentPage];
    if (!analysis) return;

    const issue = analysis.issues.find(i => i.id === issueId);
    if (!issue) return;

    issue.status = 'ignored';
    if (state.activeIssueId === issueId) {
        state.activeIssueId = null;
    }
    renderWorkspace();
}

function acceptAllCorrections() {
    const analysis = state.pageAnalyses[state.currentPage];
    if (!analysis) return;

    let appliedCount = 0;
    let updatedText = state.pages[state.currentPage];

    analysis.issues.forEach(issue => {
        if (issue.status === 'pending' && updatedText.includes(issue.original)) {
            updatedText = updatedText.replace(issue.original, issue.suggestion);
            issue.status = 'accepted';
            appliedCount++;
        }
    });

    state.pages[state.currentPage] = updatedText;
    renderWorkspace();
    showToast(`Applied ${appliedCount} correction${appliedCount === 1 ? '' : 's'} on this page!`, 'success');
}

function focusIssueCard(issueId) {
    state.activeIssueId = issueId;
    renderDocumentContent();
    renderSuggestionsSidebar();

    const card = document.getElementById(`card-${issueId}`);
    if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

function highlightTextSpan(issueId) {
    state.activeIssueId = issueId;
    if (state.editorMode !== 'highlight') {
        setEditorMode('highlight');
    } else {
        renderDocumentContent();
    }
    renderSuggestionsSidebar();

    const span = document.getElementById(`hl-${issueId}`);
    if (span) {
        span.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function toggleExportMenu() {
    document.getElementById('exportMenu').classList.toggle('hidden');
}

function getFullCombinedText(asMarkdown = false) {
    if (state.pages.length === 1) {
        return state.pages[0];
    }
    return state.pages
        .map((pageText, idx) => {
            const header = asMarkdown ? `## Page ${idx + 1}\n\n` : `--- Page ${idx + 1} ---\n\n`;
            return header + pageText;
        })
        .join('\n\n\n');
}

function copyCorrectedText() {
    const fullText = getFullCombinedText(false);
    if (!fullText) return;

    const tempTextArea = document.createElement('textarea');
    tempTextArea.value = fullText;
    tempTextArea.style.position = 'fixed';
    tempTextArea.style.left = '-9999px';
    document.body.appendChild(tempTextArea);
    tempTextArea.select();

    try {
        document.execCommand('copy');
        showToast('Corrected document copied to clipboard!', 'success');
    } catch (err) {
        showToast('Failed to copy text to clipboard.', 'error');
    } finally {
        document.body.removeChild(tempTextArea);
    }
}

function exportDocument(format) {
    document.getElementById('exportMenu').classList.add('hidden');
    const isMd = format === 'md';
    const content = getFullCombinedText(isMd);
    const baseName = state.fileName.replace(/\.[^/.]+$/, '');
    const downloadName = `${baseName}_corrected.${format}`;

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast(`Exported ${downloadName}`, 'success');
}

function escapeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
