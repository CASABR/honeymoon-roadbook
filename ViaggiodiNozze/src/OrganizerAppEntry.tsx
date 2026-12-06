import { BrowserRouter } from 'react-router-dom';
import App from './App';

const basename = import.meta.env.BASE_URL.replace(/\/$/, '');

export default function OrganizerAppEntry() {
  return <BrowserRouter basename={basename}><App /></BrowserRouter>;
}
