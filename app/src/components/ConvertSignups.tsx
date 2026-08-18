import { useCallback, useState } from 'react';
import { useAppStore } from '../store/appStore';
import { convertSignups, type ConversionResult } from '../lib/parser/signupConverter';
import { parseExcelFile } from '../lib/parser/excelParser';

interface PickedFile {
  name: string;
  buffer: ArrayBuffer;
  isCsv: boolean;
}

function FilePicker({
  id,
  title,
  hint,
  accept,
  file,
  onPick
}: {
  id: string;
  title: string;
  hint: string;
  accept: string;
  file: PickedFile | null;
  onPick: (file: PickedFile) => void;
}) {
  const [isDragging, setIsDragging] = useState(false);

  const take = useCallback(async (f: File) => {
    onPick({
      name: f.name,
      buffer: await f.arrayBuffer(),
      isCsv: /\.csv$/i.test(f.name)
    });
  }, [onPick]);

  return (
    <div
      onDrop={e => { e.preventDefault(); setIsDragging(false); const f = e.dataTransfer.files[0]; if (f) take(f); }}
      onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={e => { e.preventDefault(); setIsDragging(false); }}
      className={`border-2 border-dashed rounded-lg p-5 transition-colors ${
        isDragging
          ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30'
          : file
            ? 'border-green-400 dark:border-green-700 bg-green-50 dark:bg-green-900/20'
            : 'border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800'
      }`}
    >
      <input
        type="file"
        accept={accept}
        id={id}
        className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) take(f); }}
      />
      <label htmlFor={id} className="cursor-pointer block">
        <p className="font-semibold text-gray-700 dark:text-gray-200">{title}</p>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{hint}</p>
        <p className={`text-sm mt-3 ${file ? 'text-green-700 dark:text-green-400 font-medium' : 'text-blue-600 dark:text-blue-400'}`}>
          {file ? `✓ ${file.name}` : 'Click to choose a file, or drop one here'}
        </p>
      </label>
    </div>
  );
}

export function ConvertSignups() {
  const { setStep, setData } = useAppStore();
  const [shiftsFile, setShiftsFile] = useState<PickedFile | null>(null);
  const [signupFile, setSignupFile] = useState<PickedFile | null>(null);
  const [result, setResult] = useState<ConversionResult | null>(null);
  const [showUnmatched, setShowUnmatched] = useState(false);

  const run = () => {
    if (!shiftsFile || !signupFile) return;
    setResult(convertSignups(shiftsFile.buffer, shiftsFile.isCsv, signupFile.buffer));
    setShowUnmatched(false);
  };

  const download = () => {
    if (!result || result.workbook.byteLength === 0) return;
    const blob = new Blob([result.workbook], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ShiftSortingHat_Input.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  };

  // Feed the freshly built file straight into the optimizer, so a clean
  // conversion does not require a download-and-re-upload round trip.
  const useNow = () => {
    if (!result || result.workbook.byteLength === 0) return;
    setData(parseExcelFile(result.workbook));
  };

  const ok = result && result.errors.length === 0 && result.workbook.byteLength > 0;

  return (
    <div className="max-w-3xl mx-auto p-6">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100">Build Input from Signup Form</h2>
        <button
          onClick={() => setStep('upload')}
          className="px-4 py-2 text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
        >
          Back to Upload
        </button>
      </div>
      <p className="text-gray-600 dark:text-gray-300 mb-6">
        Turn a signup form export into the two-tab file the optimizer needs. Each choice on the
        form is matched to a shift by its wording: <strong>"Date: Role"</strong> as it appears in
        your shifts file, or a <strong>Jotform Label</strong> column if you have one holding the
        exact text the form showed.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <FilePicker
          id="convert-shifts"
          title="1. Your shifts list"
          hint=".csv or .xlsx - your normal Shifts sheet. Choices are matched on Date + Role, or on a Jotform Label column if you have one"
          accept=".csv,.xlsx,.xls"
          file={shiftsFile}
          onPick={f => { setShiftsFile(f); setResult(null); }}
        />
        <FilePicker
          id="convert-signups"
          title="2. Your signup form export"
          hint=".csv with a Name column and one column per ranked choice (e.g. '#1 Shift Preference')"
          accept=".csv"
          file={signupFile}
          onPick={f => { setSignupFile(f); setResult(null); }}
        />
      </div>

      <div className="flex justify-center mb-8">
        <button
          onClick={run}
          disabled={!shiftsFile || !signupFile}
          className={`px-8 py-3 font-semibold rounded-lg shadow-md transition-colors ${
            !shiftsFile || !signupFile
              ? 'bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          Build Input File
        </button>
      </div>

      {result && result.errors.length > 0 && (
        <div className="mb-6 p-4 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg">
          <h3 className="text-red-800 dark:text-red-300 font-semibold mb-2">Could not build the file:</h3>
          <ul className="list-disc list-inside text-red-700 dark:text-red-400 text-sm space-y-1">
            {result.errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        </div>
      )}

      {ok && (
        <div className="space-y-4">
          <div className="p-4 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg">
            <p className="text-green-800 dark:text-green-200">
              <span className="font-semibold">Built your input file.</span>{' '}
              {result.volunteers.length} volunteer(s), {result.matchedCount} ranked choice(s) matched to shifts.
            </p>
            {result.strategiesUsed.length > 0 && (
              <p className="text-green-700 dark:text-green-300 text-sm mt-1">
                Matched on{' '}
                {result.strategiesUsed
                  .map(s => (s === 'label-column' ? 'the Jotform Label column' : 'Date + Role'))
                  .join(' and ')}
                .
              </p>
            )}
          </div>

          {/* Unmatched choices are the one failure that silently costs someone
              their preferences, so they are shown loudly and in full. */}
          {result.unmatched.length > 0 && (
            <div className="p-4 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg">
              <div className="flex items-center justify-between">
                <p className="font-medium text-red-800 dark:text-red-200">
                  {result.unmatched.length} choice(s) did not match any shift
                </p>
                <button
                  onClick={() => setShowUnmatched(!showUnmatched)}
                  className="text-xs text-red-600 dark:text-red-400 hover:underline"
                >
                  {showUnmatched ? 'Hide' : 'Show all'}
                </button>
              </div>
              <p className="text-red-700 dark:text-red-300 text-sm mt-1">
                Those people lose those preferences. This almost always means the wording in your
                shifts file's <strong>Jotform Label</strong> column differs from what the form
                showed - fix the label and build again.
              </p>
              {showUnmatched && (
                <ul className="mt-2 text-xs text-red-700 dark:text-red-300 bg-red-100 dark:bg-red-900/50 p-2 rounded max-h-64 overflow-y-auto space-y-1">
                  {result.unmatched.map((u, i) => (
                    <li key={i}>
                      <span className="font-medium">{u.volunteer}</span> #{u.rank}:{' '}
                      <span className="font-mono">{u.label}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {result.warnings.map((w, i) => (
            <div key={i} className="p-4 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg">
              <p className="text-amber-800 dark:text-amber-200 text-sm">{w}</p>
            </div>
          ))}

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              onClick={useNow}
              className="px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg shadow-md"
            >
              Use this file now
            </button>
            <button
              onClick={download}
              className="px-6 py-3 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 font-semibold rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              Download .xlsx
            </button>
          </div>
          <p className="text-center text-xs text-gray-500 dark:text-gray-400">
            "Use this file now" goes straight to Review. Download it too if you want to keep or
            edit it - the Shifts tab is passed through exactly as you supplied it.
          </p>
        </div>
      )}
    </div>
  );
}
