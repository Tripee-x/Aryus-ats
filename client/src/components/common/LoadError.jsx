// Shown in place of a list or form whose data could not be loaded, so a failed
// request never looks like an empty result. Without `onRetry` the button reloads the page.
export default function LoadError({ message, onRetry = () => window.location.reload() }) {
    return (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-2xl p-6 text-sm text-red-800">
            <p className="font-semibold [overflow-wrap:anywhere]">{message}</p>
            <button
                type="button"
                onClick={onRetry}
                className="mt-4 h-9 px-4 bg-white border border-red-200 hover:border-red-300 rounded-xl text-xs font-bold cursor-pointer"
            >
                Try again
            </button>
        </div>
    );
}
