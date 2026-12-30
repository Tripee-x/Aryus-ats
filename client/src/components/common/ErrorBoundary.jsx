import React from 'react';
import { PageLoadError } from '../../routing/lazyPage';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('Uncaught error caught by ErrorBoundary:', error, errorInfo);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = '/';
  };

  render() {
    if (this.state.hasError) {
      const notLoaded = this.state.error instanceof PageLoadError;
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div role="alert" className="max-w-md w-full bg-white rounded-2xl border border-slate-200 shadow-xl p-8 text-center space-y-4">
            <div className="w-14 h-14 bg-red-50 text-red-500 rounded-2xl flex items-center justify-center mx-auto text-2xl font-bold" aria-hidden="true">
              ⚠
            </div>
            <h1 className="text-xl font-bold text-slate-900">{notLoaded ? 'This page could not be loaded' : 'Something went wrong'}</h1>
            <p className="text-sm text-slate-500 leading-relaxed">
              {notLoaded ? this.state.error.message : 'An unexpected error occurred while rendering this page.'}
            </p>
            {!notLoaded && this.state.error?.message && (
              <pre className="p-3 bg-slate-100 rounded-lg text-xs text-slate-700 text-left overflow-auto max-h-32">
                {this.state.error.message}
              </pre>
            )}
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                onClick={this.handleReload}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold transition-colors cursor-pointer"
              >
                Reload Page
              </button>
              <button
                onClick={this.handleGoHome}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-sm font-semibold transition-colors cursor-pointer"
              >
                Go to Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
