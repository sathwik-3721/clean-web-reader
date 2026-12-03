import axios from 'axios';
axios.get('https://freedium.cfd/https://medium.com/data-science-at-microsoft/how-large-language-models-work-91c362f5b78f')
  .then(res => console.log('SUCCESS'))
  .catch(err => console.log('ERROR', err.message));
