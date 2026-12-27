import { Component } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

// Garde-fou : une erreur dans un écran n'efface plus toute l'appli, on affiche le détail et on peut revenir
class Guard extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error(err, info?.componentStack); }
  render() {
    if (!this.state.err) return this.props.children;
    const msg = String(this.state.err?.stack || this.state.err).split('\n').slice(0, 6).join('\n');
    return (
      <div style={{ padding: 20, fontFamily: 'system-ui', color: 'var(--text)' }}>
        <h2>Oups, un écran a planté</h2>
        <p>Tes données sont intactes. Envoie-moi le message ci-dessous pour que je corrige :</p>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: 'var(--field)', padding: 10, borderRadius: 8 }}>{msg}</pre>
        <button className="primary" onClick={() => this.setState({ err: null })}>Revenir à l'appli</button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')).render(<Guard><App /></Guard>);
