const axios = require('axios');
axios.post('http://localhost:3000/api/fetch-article', {url: 'https://medium.com/data-science-at-microsoft/how-large-language-models-work-91c362f5b78f'})
  .then(res => console.log('SUCCESS', res.data.title))
  .catch(err => console.log('ERROR', err.response?.data || err.message));
